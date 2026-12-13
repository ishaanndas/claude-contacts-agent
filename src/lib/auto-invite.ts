import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import * as z from "zod/v4";
import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.ts";
import { buildQueue, saveDraft, sendReady, type ReadyItem } from "./ready.ts";

// Ishaan, Nov 24: when someone answers the Dec 14 invite with a plain yes ("sure", "send it", "I'd love to come"),
// or asks what the evening or TechBrig is, reply on its own without asking him: the Luma link, a short TechBrig note
// and the events page when they asked for more, plus a direct answer to anything they asked. Anything else
// (can't make it, pricing, calls, mixed questions, unsubscribes) is left for him. Runs on each scheduler tick.
const LUMA = "https://luma.com/ishaans-4qnc";
const EVENTS = "https://www.techbrig.co/events";
const INVITE = /December 14|Dec 14|ishaans-4qnc/i;
const DAILY_CAP = 60;
const FREE_MAIL = /@(gmail|googlemail|yahoo|hotmail|outlook|icloud|me|aol|proton|protonmail|live|msn)\./i;

const Read = z.object({
  intent: z.enum(["yes", "info", "other"]),
  answer: z.string(),
  sure: z.boolean(),
});

// Ishaan, Nov 25: every question in a reply gets a real answer. When the answer is not fully covered by the facts
// below, or the read is uncertain, the reply is saved as a draft for him instead of sent.
export const FACTS = `FACTS (the only things you may state):
- Monday, December 14th, 7 to 10pm, in the East Village. The exact address comes with the Luma confirmation.
- It is free. Request a spot on Luma and the host approves it right away.
- The room: people building in AI together with investors, founders and operators running businesses, many from outside tech. More than 140 people have been approved so far. No panels, no talks and no pitches, just drinks and conversation.
- Drinks are on the host for the first ten guests.
- Bringing a colleague or friend is welcome; they request their own spot on the same link.
- Photos and films from past evenings: https://www.techbrig.co/events
- TechBrig builds AI systems that take care of the day-to-day work in a business. Ishaan Das runs it and hosts the evening.
- Investing is not required: founders, operators, advisors and consultants come too.`;

const SYSTEM = `Someone was invited by email to a small evening hosted by TechBrig, a New York AI firm. Read their reply.

${FACTS}

Pick intent:
- yes: they want the invite or want to come, including a soft or conditional yes ("if I'm in town", "probably", "send it over").
- info: they mostly ask questions about the evening, the guests, the host or whether it fits them, without declining.
- other: they decline, can't make it, unsubscribe, or the reply is about something else entirely.

Then write answer: if they asked anything at all, 1 to 3 short sentences in the signer's voice that answer EVERY question directly, using only the FACTS. Ishaan writes only "I", "me" and "my", never "we", "our" or "us"; Sam writes "we" and "our". Plain and warm, no em dashes or en dashes, never quote their words back, no "Good question" openers. The rest of the email already gives the date, time, area, Luma link, approval line, a note on TechBrig and the past-evenings link, so do not repeat those unless that is what they asked; answer only their questions, in as few words as it takes. If they asked nothing, leave answer empty.

Set sure to true only when the intent is clear and every question is fully answered from the FACTS. Set sure to false when they ask for anything the FACTS do not cover (who exactly is attending or names, sponsorship, speaking, pricing for TechBrig's work, a call or meeting, a plus-several group, press, anything about their own business), when they raise something personal or unusual, or when you are not certain.`;

async function siteText(domain: string | null) {
  if (!domain) return "";
  try {
    const r = await fetch(`https://${domain}`, { signal: AbortSignal.timeout(6000), headers: { "User-Agent": "Mozilla/5.0" } });
    const html = (await r.text()).slice(0, 200_000);
    const title = html.match(/<title[^>]*>([^<]*)/i)?.[1] ?? "";
    const desc = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i)?.[1] ?? "";
    const body = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 1500);
    return `${title}\n${desc}\n${body}`;
  } catch {
    return "";
  }
}

function compose(it: ReadyItem, intent: "yes" | "info", answer: string) {
  const sam = it.signer === "Sam";
  const open = intent === "info" ? "Of course." : "Great, here's the invite:";
  const approve = sam ? "Request a spot there and we'll approve it right away, then the address comes with the confirmation." : "Request a spot there and I'll approve you right away and send over the address.";
  // Ishaan, Nov 25: no per-company line any more; the same general note for everyone.
  const about = sam
    ? "A little about us: TechBrig is an AI firm here in New York. We build AI systems that take care of the day-to-day work in a business, and Ishaan hosts these evenings to bring people building in AI together with investors, founders and operators from outside tech."
    : "A little about me: I run TechBrig, an AI firm here in New York. I build AI systems that take care of the day-to-day work in a business, and I host these evenings to bring people building in AI together with investors, founders and operators from outside tech.";
  const cal = it.calendar || "https://calendly.com/ishaandas/30min";
  const chat = sam ? `If you'd like to chat with Ishaan before the event, here's his calendar: ${cal}` : `If you'd like to chat before the event, here's my calendar: ${cal}`;
  const ans = answer.trim();
  const parts =
    intent === "info"
      ? [`Hi ${it.first},`, ans || `${open} ${about}`, ...(ans ? [about] : []), `The evening is Monday, December 14th, from 7 to 10 in the East Village, no panels and no pitches. You can see what past evenings were like here: ${EVENTS}`, `If it looks like your kind of room, here's the invite: ${LUMA}`, approve, chat, "Looking forward to seeing you there.", it.signer]
      : [`Hi ${it.first},`, ...(ans ? [ans] : []), `${open} ${LUMA}`, `It's Monday, December 14th, from 7 to 10 in the East Village. ${approve}`, about, chat, "Looking forward to seeing you there.", it.signer];
  return parts.join("\n\n").replace(/[—–]/g, ",");
}

export async function autoInvite(db: DatabaseSync, log: (s: string) => void = () => {}, dryRun = false) {
  const preview: { name: string; intent: string; text?: string }[] = [];
  if (!process.env.ANTHROPIC_API_KEY) return { sent: 0, preview };
  const day = new Date().toISOString().slice(0, 10);
  const doneToday = Number((db.prepare("select value from app_state where key = ?").get(`auto_invite_count:${day}`) as { value: string } | undefined)?.value ?? 0);
  if (doneToday >= DAILY_CAP) return { sent: 0, preview };
  const { items } = buildQueue(db, { lane: "waiting" });
  const cands = items.filter((it) => {
    const t = it.thread;
    if (t.length < 2 || t[t.length - 1].who !== "them" || !it.can_send || it.via !== "instantly") return false;
    const ourLast = [...t].reverse().find((m) => m.who === "us");
    if (!ourLast || !INVITE.test(ourLast.text) || ourLast.text.includes(LUMA)) return false; // only answers to "want the invite?"
    const key = `auto_invite:${it.id}:${t[t.length - 1].at}`;
    return !db.prepare("select 1 from app_state where key = ?").get(key);
  });
  if (!cands.length) return { sent: 0, preview };
  const client = new Anthropic();
  let sent = 0;
  for (const it of cands.slice(0, DAILY_CAP - doneToday)) {
    const last = it.thread[it.thread.length - 1];
    const key = `auto_invite:${it.id}:${last.at}`;
    const p = db.prepare("select company, title, website from people where id = ?").get(it.id) as { company: string | null; title: string | null; website: string | null } | undefined;
    const domain = p?.website?.replace(/^https?:\/\//, "").split("/")[0] || (it.email && !FREE_MAIL.test(it.email) ? it.email.split("@")[1] : null);
    let read: z.infer<typeof Read> | null = null;
    try {
      const res = await client.messages.parse({
        model: "claude-opus-5-5",
        max_tokens: 1500,
        output_config: { effort: "low", format: zodOutputFormat(Read) },
        system: SYSTEM,
        messages: [{ role: "user", content: `Signer: ${it.signer}\nTheir reply:\n${last.text.slice(0, 1200)}\n\nCompany: ${p?.company ?? it.company ?? ""}\nTitle: ${p?.title ?? ""}\nWebsite (${domain ?? "none"}):\n${await siteText(domain)}` }],
      });
      read = res.parsed_output ?? null;
    } catch (e) {
      log(`auto invite ${it.name}: read failed ${e}`);
      continue;
    }
    const text = read && read.intent !== "other" ? compose(it, read.intent, read.answer) : undefined;
    if (dryRun) { preview.push({ name: it.name, intent: `${read?.intent ?? "failed"}${read && !read.sure ? " (draft for Ishaan)" : ""}`, text }); continue; }
    db.prepare("insert into app_state (key, value) values (?, ?) on conflict (key) do update set value = excluded.value").run(key, read?.intent ?? "failed");
    if (!read || !text) continue;
    if (!read.sure) {
      // Not sure every question is answered: leave the draft in the queue for Ishaan, unsent.
      saveDraft(db, it.id, text, "Auto draft (check)", undefined, true);
      const { sendOwnerNote } = await import("./digest.ts");
      await sendOwnerNote(
        db,
        `Needs you: ${it.name} replied to the Dec 14 invite`,
        [`${it.name} <${it.to}> wrote:`, "", last.text.slice(0, 1500), "", "Draft (saved in the hub, NOT sent):", "", text, "", `Review: ${process.env.APP_URL || "https://contacts.techbrig.co"}/ready?open=${it.id}`].join("\n"),
      ).catch((e) => log(`auto invite ${it.name}: note to Ishaan failed ${e}`));
      log(`auto invite ${it.name}: drafted for Ishaan, not sent`);
      continue;
    }
    saveDraft(db, it.id, text, "Auto", undefined, true);
    const r = await sendReady(db, { ids: [it.id] }, {}, "Auto (Dec 14 invite)");
    for (const x of r) log(`auto invite ${x.name}: ${x.status}${x.detail ? ` (${x.detail})` : ""}`);
    if (r.some((x) => x.status === "sent")) sent++;
    else saveDraft(db, it.id, "", "Auto"); // blocked: leave it for Ishaan, never half-sent
  }
  if (!dryRun) db.prepare("insert into app_state (key, value) values (?, ?) on conflict (key) do update set value = excluded.value").run(`auto_invite_count:${day}`, String(doneToday + sent));
  return { sent, preview };
}
