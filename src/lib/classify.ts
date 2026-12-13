import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import * as z from "zod/v4";
import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.ts";
import { autoStatus, isOwnEmail, recomputeLast } from "./people.ts";
import { newPart } from "./text.ts";

// Labels every incoming email once. Keyword rules can't keep up with the variety of
// autoresponders, verification requests, bounces and "I've left the company" notes.
const LABELS = ["reply", "later", "no", "unsubscribe", "auto", "bounce", "moved"] as const;
export type ReplyLabel = (typeof LABELS)[number];
export const isRealReply = (l?: string | null) => l === "reply" || l === "later" || l === "no" || l === "unsubscribe";

const Result = z.object({
  items: z.array(z.object({ id: z.number(), label: z.enum(LABELS) })),
});

const SYSTEM = `You sort incoming email replies to cold outreach. For each message pick one label:
- reply: a person wrote back themselves (questions, interest, "send it", "can't make it", scheduling, referrals, thanks, anything personal)
- later: a soft no or "not now": timing is off, maybe later, reconnect next quarter or next year, not the best fit right now, keep me posted for the future
- no: a clear decline with no opening: not interested, no thanks, already have something, not a fit
- unsubscribe: asks to stop emailing, remove them, unsubscribe, opt out, wrong address remove
- auto: any automatic message (out of office, travelling, on leave, autoresponder, "we received your inquiry", sender verification or "confirm you are human" requests, support ticket confirmations, office hours notices, newsletters)
- bounce: delivery failure, mailbox does not exist, undeliverable, rejected
- moved: says the person left, the address changed or is no longer monitored, the business closed, or points to someone else, and nothing personal was written
Judge only the text given. Return one item per id.`;

export async function classifyPending(db: DatabaseSync, log: (s: string) => void = () => {}, limit = 2000) {
  if (!process.env.ANTHROPIC_API_KEY) return { labelled: 0 };
  // One-time: replies labelled "no" before "later" existed get read again.
  if (!db.prepare("select 1 from app_state where key = 'relabel_no_v2'").get()) {
    db.exec("update touches set data = json_set(data, '$.cls', null) where json_extract(data,'$.cls') = 'no'");
    db.prepare("insert into app_state (key, value) values ('relabel_no_v2', ?)").run(now());
  }
  const rows = db
    .prepare(`select id, person_id, subject, body, data from touches where dir = 'in' and channel in ('email','gmail') and json_extract(data,'$.cls') is null order by at desc limit ?`)
    .all(limit) as { id: number; person_id: number; subject: string | null; body: string | null; data: string | null }[];
  if (!rows.length) return { labelled: 0 };
  const client = new Anthropic();
  const batches: (typeof rows)[] = [];
  for (let i = 0; i < rows.length; i += 25) batches.push(rows.slice(i, i + 25));
  let labelled = 0;
  const touched = new Set<number>();

  const run = async (batch: typeof rows) => {
    const content = batch.map((r) => `<message id="${r.id}">\nSubject: ${r.subject ?? ""}\n${(newPart(r.body) || r.body || "").slice(0, 900)}\n</message>`).join("\n\n");
    const res = await client.messages.parse({
      model: "claude-opus-5-5",
      max_tokens: 4000,
      output_config: { effort: "low", format: zodOutputFormat(Result) },
      system: SYSTEM,
      messages: [{ role: "user", content }],
    });
    const out = res.parsed_output?.items ?? [];
    const byId = new Map(out.map((x) => [x.id, x.label]));
    for (const r of batch) {
      const label = byId.get(r.id) ?? (out.length ? "auto" : undefined);
      if (!label) continue;
      const d = r.data ? JSON.parse(r.data) : {};
      db.prepare("update touches set data = ? where id = ?").run(JSON.stringify({ ...d, cls: label, auto: !isRealReply(label) }), r.id);
      touched.add(r.person_id);
      labelled++;
    }
  };

  // A few requests at a time.
  for (let i = 0; i < batches.length; i += 4) {
    await Promise.all(batches.slice(i, i + 4).map((b) => run(b).catch((e) => log(`classify: ${e}`))));
    log(`classified ${Math.min((i + 4) * 25, rows.length)} of ${rows.length}`);
  }

  // Statuses follow each person's latest labelled message.
  for (const pid of touched) {
    recomputeLast(db, pid);
    const last = db
      .prepare(`select at, json_extract(data,'$.cls') cls from touches where person_id = ? and dir = 'in' and json_extract(data,'$.cls') is not null order by at desc limit 1`)
      .get(pid) as { at: string; cls: string } | undefined;
    if (!last) continue;
    if (last.cls === "unsubscribe") autoStatus(db, pid, "unsubscribed", last.at);
    else if (last.cls === "later") {
      // A "not now" after an automatic Pass becomes Later; a status Ishaan set stays.
      const cur = db.prepare("select status, status_source from people where id = ?").get(pid) as { status: string; status_source: string | null };
      if (cur.status_source !== "manual") db.prepare("update people set status = 'later', status_at = ?, status_source = 'auto' where id = ?").run(last.at, pid);
    } else if (last.cls === "no") autoStatus(db, pid, "pass", last.at);
    else if (last.cls === "bounce") autoStatus(db, pid, "bounced", last.at);
    else if (last.cls === "moved") autoStatus(db, pid, "pass", last.at);
  }
  db.prepare("insert into app_state (key, value) values ('classified_at', ?) on conflict (key) do update set value = excluded.value").run(now());
  return { labelled };
}

// Emails Instantly logs as received but that came from one of Ishaan's own addresses
// (he answered from Gmail inside the thread) are his messages, not theirs.
export function fixOwnInbound(db: DatabaseSync) {
  const rows = db.prepare(`select id, person_id, data from touches where dir = 'in' and json_extract(data,'$.from') is not null`).all() as { id: number; person_id: number; data: string }[];
  const touched = new Set<number>();
  for (const r of rows) {
    const d = JSON.parse(r.data);
    if (!isOwnEmail(d.from)) continue;
    db.prepare("update touches set dir = 'out', data = ? where id = ?").run(JSON.stringify({ ...d, cls: null, auto: false, kind: "manual" }), r.id);
    touched.add(r.person_id);
  }
  for (const pid of touched) recomputeLast(db, pid);
  return touched.size;
}
