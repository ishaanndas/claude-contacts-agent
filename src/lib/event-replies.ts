import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import * as z from "zod/v4";
import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.ts";
import { FACTS } from "./auto-invite.ts";
import { BLOCKED, OWNER_CC, SAM_MAILBOX } from "./followup-config.ts";
import { addTouch, isOwnEmail, setStatus } from "./people.ts";
import { bodyHtml, saveDraft } from "./ready.ts";
import { newPart } from "./text.ts";

// Ishaan, Nov 24 to 27: every reply in a Dec 14 invite thread gets handled without his laptop open.
// auto-invite.ts sends the link to plain yeses and questions before the link went out. This handles the rest:
//   registered / see you, looped in a colleague, can't find the link, simple logistics -> short reply, sent
//   can't make it but wants the next one -> "I'll make sure you hear about the next one first", sent
//   plain decline, out of office -> nothing
//   unsubscribe -> Instantly blocklist (domain too if they ask for the company) + status unsubscribed, no reply
//   anything substantive or unclear -> draft saved in the hub, not sent, and a note to Ishaan with it verbatim
// Every sent reply CCs ishaan@techbrig.co. Never emails anyone on the do-not-email list.
const INVITE = /December 14|Dec 14|ishaans-4qnc/i;
const LUMA = "https://luma.com/ishaans-4qnc";
const START = process.env.EVENT_REPLIES_START || "2026-11-27T18:46:00Z"; // replies before this were handled by hand from the laptop
const DAILY_CAP = 40;
const NEVER = /celia davis/i;

const Read = z.object({
  intent: z.enum(["registered", "colleague", "logistics", "cant_next", "decline", "unsubscribe", "auto", "substantive"]),
  block_domain: z.boolean(),
  signed_name: z.string(),
  colleague_emails: z.array(z.string()),
  reply: z.string(),
  sure: z.boolean(),
});

const SYSTEM = `Someone was invited by email to a small evening hosted by TechBrig, a New York AI firm, and has written back. You get our last message and their reply. Read it and write the response.

${FACTS}
- Invite link (request a spot, approved right away): ${LUMA}

Pick intent:
- registered: they registered, said see you there, thanks, or a short confirmation that needs only a warm acknowledgement.
- colleague: they looped in, forwarded to or want to bring a colleague or friend.
- logistics: a simple question fully answered by the FACTS (time, area, address, cost, can't find the link, dress, can I bring someone).
- cant_next: they can't make it (or probably can't) and are open to future ones ("keep me posted", "next time", "maybe the next one"), or a plain "can't make it" with no hostility.
- decline: a plain no with no opening for the future ("no", "no thanks", "not interested").
- unsubscribe: asks to stop emailing, remove them, unsubscribe. block_domain true only if they ask to remove their whole company or team.
- auto: out of office or any automatic message.
- substantive: anything else, including pricing, a call or meeting, questions about TechBrig's work or their own business, a pitch to us, sponsorship, speaking, who exactly is attending, or anything unclear.

signed_name: the first name they sign with, else the first name in their address or greeting, else empty.
colleague_emails: email addresses of colleagues they want included, written in their reply; else empty.

reply: for registered, colleague, logistics, cant_next and substantive, the full email body in the signer's voice, starting "Hi <signed_name>," and ending with the signer's first name on its own line. 2 to 4 short sentences. For cant_next use this idea: "No worries at all, thanks for letting me know. I'll make sure you hear about the next one first." For colleague: thank them and say the colleague can request a spot on the same link and the host will approve it, with the link. For substantive, write the best honest draft using only the FACTS and say the host will follow up on anything not covered; never invent prices, availability or facts. For decline, unsubscribe and auto, leave reply empty.
Rules: Ishaan writes only "I", "me", "my", never "we", "our", "us"; Sam writes "we" and "our" and refers to Ishaan by name. Plain and warm. No em dashes or en dashes. Never quote their words back. No "Good question" or "Fair question" openers. No exclamation marks.

sure: true only when the intent is clear and, for a sent reply, everything they asked is fully answered by the FACTS. substantive is never sure.`;

type Cand = { pid: number; name: string; email: string | null; status: string; at: string; body: string; subject: string | null; ref: string; data: any; ourLast: string };

function candidates(db: DatabaseSync, since: string): Cand[] {
  const rows = db
    .prepare(
      `select t.person_id pid, t.at, t.body, t.subject, t.ref, t.data, p.full_name name, p.email, p.status
         from touches t join people p on p.id = t.person_id
        where t.dir = 'in' and t.ref like 'instantly:%' and t.at > ? and json_extract(t.data,'$.cls') is not null
          and t.at = (select max(at) from touches x where x.person_id = t.person_id and x.channel <> 'meeting')
        order by t.at asc`,
    )
    .all(since) as any[];
  const outQ = db.prepare(`select body from touches where person_id = ? and dir = 'out' and at < ? order by at desc limit 3`);
  const out: Cand[] = [];
  for (const r of rows) {
    const data = JSON.parse(r.data || "{}");
    const outs = (outQ.all(r.pid, r.at) as { body: string }[]).map((o) => o.body || "");
    if (!outs.some((b) => INVITE.test(b))) continue; // not a Dec 14 thread
    out.push({ pid: r.pid, name: r.name, email: r.email, status: r.status, at: r.at, body: r.body, subject: r.subject, ref: r.ref, data, ourLast: newPart(outs[0] ?? "") });
  }
  return out;
}

const getState = (db: DatabaseSync, key: string) => (db.prepare("select value from app_state where key = ?").get(key) as { value: string } | undefined)?.value;
const setState = (db: DatabaseSync, key: string, v: string) =>
  db.prepare("insert into app_state (key, value) values (?, ?) on conflict (key) do update set value = excluded.value").run(key, v);

async function blocklist(value: string) {
  const { api } = await import("./instantly.ts");
  await api("/block-lists-entries", { method: "POST", body: { bl_value: value } }).catch((e) => {
    if (!/exist|duplicate/i.test(String(e))) throw e;
  });
}

export async function eventReplies(db: DatabaseSync, log: (s: string) => void = () => {}, dryRun = false, since?: string) {
  const preview: { name: string; intent: string; action: string; text?: string }[] = [];
  if (!process.env.ANTHROPIC_API_KEY) return { sent: 0, preview };
  const day = new Date().toISOString().slice(0, 10);
  const doneToday = Number(getState(db, `event_reply_count:${day}`) ?? 0);
  let sent = 0;
  const client = new Anthropic();
  for (const c of candidates(db, dryRun && since ? since : START)) {
    if (doneToday + sent >= DAILY_CAP) break;
    const key = `event_reply:${c.pid}:${c.at}`;
    if (getState(db, key)) continue;
    const cls = c.data.cls as string;
    const theirs = newPart(c.body).slice(0, 1500);
    const to = (c.data.from || c.data.lead || c.email || "").toLowerCase();
    const mark = (v: string) => !dryRun && setState(db, key, v);
    if (NEVER.test(c.name) || BLOCKED.includes(to) || !to || isOwnEmail(to)) { mark("skip"); continue; }
    if (["auto", "bounce", "moved"].includes(cls)) { mark(cls); continue; }
    // Before the link went out, auto-invite answers plain yeses and questions; wait for its read.
    if (cls === "reply" && !c.ourLast.includes(LUMA.replace(/^https?:\/\//, ""))) {
      const ai = getState(db, `auto_invite:${c.pid}:${c.at}`);
      if (!ai || ai === "yes" || ai === "info" || ai === "failed") continue;
    }
    const mailbox = c.data.mailbox as string | undefined;
    if (!mailbox) { mark("no mailbox"); continue; }
    const signer = SAM_MAILBOX.test(mailbox) ? "Sam" : "Ishaan";

    let read: z.infer<typeof Read> | null = null;
    try {
      const res = await client.messages.parse({
        model: "claude-opus-5-5",
        max_tokens: 1500,
        output_config: { effort: "low", format: zodOutputFormat(Read) },
        system: SYSTEM,
        messages: [{ role: "user", content: `Signer: ${signer}\nTheir name on file: ${c.name}\nTheir address: ${to}\n\nOur last message:\n${c.ourLast.slice(0, 1200)}\n\nTheir reply:\n${theirs}` }],
      });
      read = res.parsed_output ?? null;
    } catch (e) {
      log(`event reply ${c.name}: read failed ${e}`);
      continue;
    }
    if (!read) continue;
    const text = read.reply.trim().replace(/\s*[—–]\s*/g, ", ");

    if (read.intent === "unsubscribe" || cls === "unsubscribe") {
      const dom = to.split("@")[1];
      preview.push({ name: c.name, intent: "unsubscribe", action: `blocklist ${to}${read.block_domain && dom ? ` + ${dom}` : ""}, status unsubscribed` });
      if (dryRun) continue;
      await blocklist(to);
      if (read.block_domain && dom) await blocklist(dom);
      setStatus(db, [c.pid], "unsubscribed");
      mark("unsubscribe");
      log(`event reply ${c.name}: unsubscribed and blocklisted`);
      continue;
    }
    if (read.intent === "decline" || read.intent === "auto") {
      preview.push({ name: c.name, intent: read.intent, action: "no reply" });
      mark(read.intent);
      continue;
    }
    const sendable = read.sure && read.intent !== "substantive" && text.length > 20;
    if (!sendable) {
      preview.push({ name: c.name, intent: read.intent, action: "draft for Ishaan", text });
      if (dryRun) continue;
      if (text) saveDraft(db, c.pid, text, "Auto draft (check)", undefined, true);
      mark("draft");
      const { sendOwnerNote } = await import("./digest.ts");
      await sendOwnerNote(
        db,
        `Needs you: ${c.name} replied to the Dec 14 invite`,
        [`${c.name} <${to}> wrote:`, "", theirs, "", "Draft (saved in the hub, NOT sent):", "", text || "(no draft)", "", `Review: ${process.env.APP_URL || "https://contacts.techbrig.co"}/ready`].join("\n"),
      ).catch((e) => log(`event reply ${c.name}: note to Ishaan failed ${e}`));
      log(`event reply ${c.name}: drafted for Ishaan, not sent`);
      continue;
    }

    const cc = [...OWNER_CC, ...read.colleague_emails.map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e) && !isOwnEmail(e) && !BLOCKED.includes(e))];
    preview.push({ name: c.name, intent: read.intent, action: `send from ${mailbox}, cc ${cc.join(", ")}`, text });
    if (dryRun) continue;
    const subject = c.subject ? (/^re:/i.test(c.subject) ? c.subject : `Re: ${c.subject}`) : "Re:";
    const logSend = (status: string, extra: { error?: string | null; email_id?: string | null } = {}) =>
      db.prepare(
        `insert into ready_sends (person_id, at, lane, step, via, mailbox, subject, cc, to_addr, body, status, error, email_id, by) values (?, ?, 'waiting', null, 'instantly', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(c.pid, now(), mailbox, subject, cc.join(","), to, text, status, extra.error ?? null, extra.email_id ?? null, "Auto (Dec 14 reply)");
    try {
      const { api } = await import("./instantly.ts");
      const j = await api("/emails/reply", {
        method: "POST",
        body: { reply_to_uuid: c.ref.slice("instantly:".length), eaccount: mailbox, subject, cc_address_email_list: cc.join(","), body: { text, html: bodyHtml(text) } },
      });
      const sentTo = String(j?.to_address_email_list ?? "").toLowerCase();
      const wrong = sentTo && (sentTo.split(/[,\s]+/).some((a: string) => a && isOwnEmail(a)) || !sentTo.includes(to));
      logSend(wrong ? "sent-check" : "sent", { email_id: j?.id ?? null, error: wrong ? `Instantly says it went to ${sentTo}` : null });
      addTouch(db, c.pid, { at: new Date().toISOString(), channel: "email", dir: "out", subject, body: text, ref: `instantly:${j?.id ?? `evreply-${c.pid}-${Date.now()}`}`, data: { mailbox, kind: "manual", via: "event-replies" } });
      mark(`sent:${read.intent}`);
      sent++;
      log(`event reply ${c.name}: ${read.intent} reply sent from ${mailbox}${wrong ? ` (CHECK: went to ${sentTo})` : ""}`);
    } catch (e) {
      logSend("failed", { error: String(e).slice(0, 300) });
      mark("failed");
      log(`event reply ${c.name}: send failed ${e}`);
    }
  }
  if (!dryRun && sent) setState(db, `event_reply_count:${day}`, String(doneToday + sent));
  return { sent, preview };
}
