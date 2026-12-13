import type { DatabaseSync } from "node:sqlite";
import { accessToken } from "./gmail.ts";
import { buildQueue, readySummary, type ReadyItem } from "./ready.ts";

// The morning list, emailed to Ishaan from his own connected Gmail, once a day at 8am New York.
// Fixed recipient: it only ever goes to Ishaan. Nothing else is sent from here.
const TO = "ishaan@techbrig.co";
const HOUR = 8;
const APP = () => process.env.APP_URL || "https://contacts.techbrig.co";

const etDay = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const etHour = (d = new Date()) => Number(d.toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false }));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function line(i: ReadyItem) {
  const who = `${i.name}${i.company ? `, ${i.company}` : ""}`;
  const when = i.lane === "waiting" ? `wrote ${i.days_since_in === 0 ? "today" : `${i.days_since_in}d ago`}` : `follow-up ${i.step ?? 1}`;
  return { who, rest: [i.lane_label, when, i.campaign].filter(Boolean).join(" · "), note: i.needs_you ? i.note : null };
}

export function digestBody(db: DatabaseSync) {
  const q = buildQueue(db);
  const sm = readySummary(q, db);
  const yesterday = etDay(new Date(Date.now() - 86_400_000));
  const sections: [string, ReadyItem[]][] = [
    ["Needs you", q.items.filter((i) => i.needs_you)],
    ["Restaurants", q.items.filter((i) => !i.needs_you && i.restaurant && i.lane !== "event")],
    ["They wrote yesterday or today", q.items.filter((i) => !i.needs_you && !i.restaurant && i.last_in_at && etDay(new Date(i.last_in_at)) >= yesterday)],
    ["Hot", q.items.filter((i) => !i.needs_you && !i.restaurant && i.lane === "hot" && !(i.last_in_at && etDay(new Date(i.last_in_at)) >= yesterday))],
    ["Waiting on you", q.items.filter((i) => !i.needs_you && !i.restaurant && i.lane === "waiting" && !(i.last_in_at && etDay(new Date(i.last_in_at)) >= yesterday))],
  ];
  const ev = q.items.filter((i) => i.lane === "event" && !i.needs_you && !(i.last_in_at && etDay(new Date(i.last_in_at)) >= yesterday)).length;
  const link = `${APP()}/ready?sort=restaurants`;
  const head = `${sm.total} due today: ${sm.counts.waiting} waiting, ${sm.counts.hot} hot, ${sm.counts.event} event. ${sm.ticked} drafted and ticked, ${sm.needs_you} need you.`;
  const text = [
    head,
    "",
    ...sections.filter(([, l]) => l.length).flatMap(([t, l]) => [`${t} (${l.length})`, ...l.map((i) => { const x = line(i); return `- ${x.who} · ${x.rest}${x.note ? `\n  ${x.note}` : ""}`; }), ""]),
    ev ? `Plus ${ev} event nudges for the Dec 2 dinner.` : "",
    "",
    `Review and send: ${link}`,
  ].join("\n");
  const html = [
    `<p>${esc(head)}</p>`,
    ...sections
      .filter(([, l]) => l.length)
      .map(([t, l]) => `<p><b>${esc(t)} (${l.length})</b></p><ul>${l.map((i) => { const x = line(i); return `<li><b>${esc(x.who)}</b> · ${esc(x.rest)}${x.note ? `<br><i>${esc(x.note)}</i>` : ""}</li>`; }).join("")}</ul>`),
    ev ? `<p>Plus ${ev} event nudges for the Dec 2 dinner.</p>` : "",
    `<p><a href="${link}">Review and send</a></p>`,
  ].join("");
  return { subject: `Follow-ups for ${new Date().toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" })}: ${sm.total} due, ${sm.needs_you} need you`, text, html };
}

export async function sendDigest(db: DatabaseSync) {
  const acct = (db.prepare("select * from mail_accounts where email = ?").get(TO) ?? db.prepare("select * from mail_accounts order by created_at limit 1").get()) as any;
  if (!acct) throw new Error("No Gmail connected");
  const token = await accessToken(db, acct);
  const { subject, text, html } = digestBody(db);
  const b = "digest" + Date.now();
  const mime = [
    `To: ${TO}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${b}"`,
    "",
    `--${b}`, "Content-Type: text/plain; charset=UTF-8", "", text,
    `--${b}`, "Content-Type: text/html; charset=UTF-8", "", html,
    `--${b}--`,
  ].join("\r\n");
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw: Buffer.from(mime).toString("base64url") }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || `Gmail ${r.status}`);
  db.prepare("insert into app_state (key, value) values ('digest_sent', ?) on conflict (key) do update set value = excluded.value").run(etDay());
  return { to: TO, from: acct.email, id: j.id as string, subject };
}

// A short note to Ishaan only (fixed recipient), e.g. a reply that needs him. Plain text.
export async function sendOwnerNote(db: DatabaseSync, subject: string, text: string) {
  const acct = (db.prepare("select * from mail_accounts where email = ?").get(TO) ?? db.prepare("select * from mail_accounts order by created_at limit 1").get()) as any;
  if (!acct) throw new Error("No Gmail connected");
  const token = await accessToken(db, acct);
  const mime = [`To: ${TO}`, `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "", text].join("\r\n");
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw: Buffer.from(mime).toString("base64url") }),
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error?.message || `Gmail ${r.status}`);
}

// Called from the scheduler every 10 minutes: sends once, the first tick after 8am.
// Only the deployed hub sends it, so a local copy of the database never mails a second one.
export async function maybeSendDigest(db: DatabaseSync, log: (s: string) => void) {
  if (!process.env.RAILWAY_ENVIRONMENT_NAME || etHour() < HOUR) return;
  const last = (db.prepare("select value from app_state where key = 'digest_sent'").get() as { value: string } | undefined)?.value;
  if (last === etDay()) return;
  const r = await sendDigest(db).catch(async (e) => {
    if (!/quota|rate/i.test(String(e))) throw e;
    await new Promise((ok) => setTimeout(ok, 65_000));
    return sendDigest(db);
  });
  log(`digest sent to ${r.to} from ${r.from}`);
}
