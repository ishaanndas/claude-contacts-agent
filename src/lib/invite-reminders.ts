import type { DatabaseSync } from "node:sqlite";
import { buildQueue, saveDraft, sendReady } from "./ready.ts";

// Ishaan, Nov 29 (later): at most 2 reminders per person in all, after Phil Kirschner said the pace put him off.
// Ishaan, Nov 29: every 4 days per person, not daily (the run still checks once a day, so people are staggered).
// Ishaan, Nov 25: daily now, not every other day, and none on Thanksgiving; the Friday after opens with a Thanksgiving line.
// Ishaan, Nov 24: anyone from the campaigns who asked for the Dec 14 invite, got the link, and still isn't on the Luma
// list gets a reminder until they sign up. Each run reads the Luma guest list first (LUMA_API_KEY), so it never writes to
// someone already registered, approved, pending or declined. One run a day after 10am New York time; a person gets at
// most one reminder a day, at most 12 in all, and none after Dec 12. Anyone who wrote back after our link is
// left alone (that is a conversation, not a reminder).
const EVENT = "evt-FzMZqFzEEDmBw3d";
const LUMA = "https://luma.com/ishaans-4qnc";
const BY = "Auto (Dec 14 reminder)";
const LAST_DAY = "2026-12-12";
const MAX = 2;
const GAP_MS = 92 * 3_600_000; // 4 days less a few hours, so the 10am daily run lands on day 4
const SKIP_DAYS = ["2026-11-26"];
const THANKSGIVING_AFTER = "2026-11-27";
// People Ishaan asked to leave out of reminders (Nov 25: a guest).
const EXCLUDE = new Set([39620]);

async function lumaRegistered() {
  const key = process.env.LUMA_API_KEY;
  if (!key) throw new Error("LUMA_API_KEY missing");
  const emails = new Set<string>(), names = new Set<string>();
  let cursor: string | null = null;
  for (let i = 0; i < 100; i++) {
    const r = await fetch(`https://public-api.luma.com/v1/event/get-guests?event_api_id=${EVENT}&pagination_limit=100${cursor ? `&pagination_cursor=${encodeURIComponent(cursor)}` : ""}`, { headers: { "x-luma-api-key": key } });
    if (!r.ok) throw new Error(`Luma ${r.status}`);
    const j = (await r.json()) as { entries: { approval_status: string; email?: string; user_email?: string; name?: string; user_name?: string }[]; has_more: boolean; next_cursor: string | null };
    for (const e of j.entries) {
      if (e.approval_status === "invited") continue; // invited by Ishaan on Luma but never answered: not signed up
      const em = (e.email || e.user_email || "").toLowerCase();
      if (em) emails.add(em);
      const n = (e.name || e.user_name || "").trim().toLowerCase();
      if (n.includes(" ")) names.add(n);
    }
    if (!j.has_more) break;
    cursor = j.next_cursor;
  }
  return { emails, names };
}

const nyNow = () => new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));

export async function inviteReminders(db: DatabaseSync, log: (s: string) => void = () => {}, opts: { dryRun?: boolean; force?: boolean } = {}) {
  const preview: { id: number; name: string; email: string | null; reminders: number; text?: string; skip?: string }[] = [];
  const ny = nyNow();
  const today = `${ny.getFullYear()}-${String(ny.getMonth() + 1).padStart(2, "0")}-${String(ny.getDate()).padStart(2, "0")}`;
  if (!opts.force) {
    if (today > LAST_DAY || SKIP_DAYS.includes(today) || ny.getHours() < 10) return { sent: 0, preview };
    const last = db.prepare("select value from app_state where key = 'invite_reminders_day'").get() as { value: string } | undefined;
    if (last?.value === today) return { sent: 0, preview };
  }
  const reg = await lumaRegistered();
  // People we sent the link to after they wrote to us.
  const rows = db
    .prepare(
      `select o.person_id as id, max(o.at) as link_at from touches o
       where o.dir = 'out' and o.body like ? and exists (select 1 from touches i where i.person_id = o.person_id and i.dir = 'in' and i.at < o.at and i.at > '2026-11-22')
       group by o.person_id`,
    )
    .all(`%${LUMA.replace("https://", "")}%`) as { id: number; link_at: string }[];
  const now = Date.now();
  let sent = 0;
  for (const r of rows) {
    const p = db.prepare("select full_name, status from people where id = ?").get(r.id) as { full_name: string | null; status: string | null } | undefined;
    const emails = (db.prepare("select value from identities where person_id = ? and kind = 'email'").all(r.id) as { value: string }[]).map((x) => x.value.toLowerCase());
    const row = { id: r.id, name: p?.full_name ?? String(r.id), email: emails[0] ?? null, reminders: 0 } as (typeof preview)[number];
    if (emails.some((e) => reg.emails.has(e)) || (p?.full_name && reg.names.has(p.full_name.trim().toLowerCase()))) { row.skip = "on the Luma list"; preview.push(row); continue; }
    if (EXCLUDE.has(r.id)) { row.skip = "left out by Ishaan"; preview.push(row); continue; }
    if (["unsubscribed", "pass", "bounced", "client", "later"].includes(p?.status ?? "")) { row.skip = `status ${p?.status}`; preview.push(row); continue; }
    const lastIn = db.prepare("select max(at) as at from touches where person_id = ? and dir = 'in'").get(r.id) as { at: string | null };
    if (lastIn.at && lastIn.at > r.link_at) { row.skip = "wrote back after the link"; preview.push(row); continue; }
    const lastOut = db.prepare("select max(at) as at from touches where person_id = ? and dir = 'out'").get(r.id) as { at: string | null };
    row.reminders = (db.prepare("select count(*) as n from ready_sends where person_id = ? and by = ? and status = 'sent'").get(r.id, BY) as { n: number }).n;
    if (row.reminders >= MAX) { row.skip = `already reminded ${MAX} times`; preview.push(row); continue; }
    if (lastOut.at && now - Date.parse(lastOut.at) < GAP_MS) { row.skip = "emailed in the last 4 days"; preview.push(row); continue; }
    // A forced draft lets the reminder through snoozes and event-lane touch caps (Nov 27: the follow-up run snoozes
    // people who already got the link, which was silently blocking their reminders). Someone's own saved draft wins.
    const st = db.prepare("select draft, draft_by from ready_state where person_id = ?").get(r.id) as { draft: string | null; draft_by: string | null } | undefined;
    if (st?.draft && st.draft_by !== BY) { row.skip = "has another saved draft"; preview.push(row); continue; }
    saveDraft(db, r.id, "Invite reminder", BY, undefined, true);
    const it = buildQueue(db, { ids: [r.id], early: true }).items.find((x) => x.id === r.id);
    if (!it || !it.can_send) { saveDraft(db, r.id, "", BY); row.skip = "no thread to reply in"; preview.push(row); continue; }
    const sam = it.signer === "Sam";
    const we = sam ? "we'll" : "I'll";
    const lead = [
      "A quick reminder in case it slipped through: here's the link for Monday, December 14th, from 7 to 10 in the East Village:",
      "Just bumping this up in case it got buried. Here's the link for Monday, December 14th, 7 to 10 in the East Village:",
      "One more note on Monday, December 14th, 7 to 10 in the East Village, in case it's still on your list:",
    ][row.reminders % 3];
    row.text = [
      `Hi ${/^[A-Z]{2,}$/.test(it.first) ? it.first[0] + it.first.slice(1).toLowerCase() : it.first},`,
      `${today === THANKSGIVING_AFTER ? "Hope you had a good Thanksgiving. " : ""}${lead} ${LUMA}`,
      `Once you request a spot ${we} approve it right away, and it'll be on your calendar with the address.`,
      it.signer,
    ].join("\n\n");
    preview.push(row);
    if (opts.dryRun) { saveDraft(db, r.id, "", BY); continue; }
    saveDraft(db, r.id, row.text, BY, undefined, true);
    const res = await sendReady(db, { ids: [r.id] }, {}, BY);
    for (const x of res) log(`invite reminder ${x.name}: ${x.status}${x.detail ? ` (${x.detail})` : ""}`);
    if (res.some((x) => x.status === "sent")) sent++;
    else saveDraft(db, r.id, "", BY);
  }
  if (!opts.dryRun) db.prepare("insert into app_state (key, value) values ('invite_reminders_day', ?) on conflict (key) do update set value = excluded.value").run(today);
  return { sent, preview };
}
