import type { DatabaseSync } from "node:sqlite";
import { now, transaction } from "./db.ts";
import { htmlToText, newPart } from "./text.ts";
import { addMembership, addTouch, autoStatus, bumpLast, isOwnEmail, mergePeople, reclassifyReplies, normEmail, setOwnAddresses, upsertPerson } from "./people.ts";

const BASE = "https://api.instantly.ai/api/v2";

function key() {
  const k = process.env.INSTANTLY_API_KEY;
  if (!k) throw new Error("INSTANTLY_API_KEY is not set");
  return k;
}

// The email list allows 20 requests a minute; space those calls to stay under it.
let lastEmailCall = 0;

export async function api<T = any>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const isEmails = path.startsWith("/emails?") || path.startsWith("/emails/");
  for (let attempt = 0; attempt < (isEmails ? 10 : 5); attempt++) {
    if (isEmails) {
      const wait = lastEmailCall + 3200 - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastEmailCall = Date.now();
    }
    const res = await fetch(BASE + path, {
      method: init?.method || "GET",
      headers: { Authorization: `Bearer ${key()}`, "Content-Type": "application/json" },
      body: init?.body ? JSON.stringify(init.body) : undefined,
    }).catch(() => null);
    if (res?.ok) return (await res.json()) as T;
    if (res && res.status !== 429 && res.status < 500) throw new Error(`Instantly ${res.status} ${path}: ${(await res.text()).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, res?.status === 429 ? (isEmails ? 62_000 : 8000 * (attempt + 1)) : 1500 * (attempt + 1)));
  }
  throw new Error(`Instantly gave up on ${path}`);
}

// Instantly lead status: 1 active, 2 paused, 3 completed, -1 bounced, -2 unsubscribed, -3 skipped.
// Interest: 1 interested, 2 meeting booked, 3 meeting completed, 4 won, 0 out of office, -1 not interested, -2 wrong person, -3 lost.
function leadState(l: any) {
  if (l.status === -1) return "Bounced";
  if (l.status === -2) return "Unsubscribed";
  if (l.email_reply_count > 0) return "Replied";
  if (l.status === 3) return "Finished";
  if (l.timestamp_last_contact) return "Sending";
  return "Queued";
}

export type SyncReport = { campaigns: number; leads: number; replies: number; statusChanges: number; ms: number };

export async function syncInstantly(db: DatabaseSync, log: (s: string) => void = () => {}): Promise<SyncReport> {
  const t0 = Date.now();
  let leads = 0,
    replies = 0,
    changes = 0;

  const camps: any[] = [];
  let after: string | undefined;
  do {
    const j = await api(`/campaigns?limit=100${after ? `&starting_after=${after}` : ""}`);
    camps.push(...j.items);
    after = j.next_starting_after;
  } while (after);
  const boxes = await syncMailboxes(db, camps);
  log(`${boxes} mailboxes`);

  for (const c of camps) {
    const all: any[] = [];
    let sa: string | undefined;
    do {
      const j = await api("/leads/list", { method: "POST", body: { campaign: c.id, limit: 100, starting_after: sa } });
      all.push(...j.items);
      sa = j.next_starting_after;
    } while (sa);
    log(`${c.name}: ${all.length} leads`);

    transaction(db, () => {
      db.prepare(
        `insert into campaigns (id, name, status, mailboxes, daily_cap, leads, synced_at) values (?, ?, ?, ?, ?, ?, ?)
         on conflict (id) do update set name = excluded.name, status = excluded.status, mailboxes = excluded.mailboxes,
           daily_cap = excluded.daily_cap, leads = excluded.leads, synced_at = excluded.synced_at`,
      ).run(c.id, c.name, c.status, (c.email_list || []).length, c.daily_limit ?? null, all.length, now());

      for (const l of all) {
        const p = l.payload || {};
        const id = upsertPerson(db, {
          email: l.email,
          linkedin: p.linkedin || p.linkedIn || p.linkedin_url || l.linkedin_url,
          ids: [{ kind: "instantly", value: l.id }],
          first_name: l.first_name,
          last_name: l.last_name,
          company: l.company_name,
          title: l.job_title || p.title,
          website: l.website || l.company_domain,
        });
        if (id == null) continue;
        leads++;
        const step = l.status_summary?.lastStep?.stepID as string | undefined;
        addMembership(db, id, "campaign", c.id, leadState(l), l.timestamp_last_contact ?? l.timestamp_created, {
          lead_id: l.id,
          step: step ? Number(step.split("_")[1]) + 1 : 0,
          interest: l.lt_interest_status ?? null,
          from: l.status_summary?.lastStep?.from ?? null,
        });
        // When the last step went out; timestamp_last_contact also moves when they reply.
        const sentAt = l.status_summary?.lastStep?.timestamp_executed ?? (l.email_reply_count ? null : l.timestamp_last_contact);
        if (sentAt) bumpLast(db, id, sentAt, "out", "instantly");

        const at = l.timestamp_last_touch || l.timestamp_last_contact || l.timestamp_updated;
        let s: Parameters<typeof autoStatus>[2] | null = null;
        if (l.status === -2) s = "unsubscribed";
        else if (l.status === -1) s = "bounced";
        else if (l.lt_interest_status >= 2) s = l.lt_interest_status === 4 ? "client" : "meeting";
        else if (l.lt_interest_status === 1) s = "interested";
        else if (l.lt_interest_status === -1) s = "pass";
        else if (l.email_reply_count > 0 && l.lt_interest_status !== 0) s = "replied";
        else if (l.timestamp_last_contact) s = "contacted";
        else s = "in_campaign";
        if (s && autoStatus(db, id, s, at)) changes++;
      }
    });
  }

  // Every email in and out (campaign steps, replies, hand-written answers) since the
  // last pass. The first pass walks the whole history.
  replies += await syncReplies(db, log);
  const since = db.prepare("select value from app_state where key = 'emails_synced_to'").get() as { value: string } | undefined;
  const r = await syncEmails(db, since?.value ?? null, log, { maxPages: 150 });
  replies += r.replies;
  changes += r.changes;
  // Instantly counts out-of-office mail as a reply. If every message we have from
  // someone is automatic, they haven't really answered yet.
  const undo = db
    .prepare(
      `update people set status = 'contacted', status_source = 'auto', status_at = ?
        where status = 'replied' and status_source = 'auto'
          and exists (select 1 from touches t where t.person_id = people.id and t.dir = 'in')
          and not exists (select 1 from touches t where t.person_id = people.id and t.dir = 'in' and coalesce(json_extract(t.data, '$.auto'), 0) = 0)`,
    )
    .run(now());
  changes += Number(undo.changes);

  db.prepare("insert into app_state (key, value) values ('instantly_synced_at', ?) on conflict (key) do update set value = excluded.value").run(now());
  return { campaigns: camps.length, leads, replies, statusChanges: changes, ms: Date.now() - t0 };
}

// Mailboxes (sending inboxes) with their domain, health, cap and campaigns. They also
// define which addresses are Ishaan's own.
export async function syncMailboxes(db: DatabaseSync, camps: any[]) {
  const all: any[] = [];
  let sa: string | undefined;
  do {
    const j = await api(`/accounts?limit=100${sa ? `&starting_after=${sa}` : ""}`);
    all.push(...j.items);
    sa = j.next_starting_after;
  } while (sa);
  const inCamp = new Map<string, string[]>();
  for (const c of camps) for (const e of c.email_list || []) inCamp.set(e.toLowerCase(), [...(inCamp.get(e.toLowerCase()) || []), c.id]);
  transaction(db, () => {
    const st = db.prepare(
      `insert into mailboxes (email, domain, name, status, warmup_status, warmup_score, daily_limit, campaigns, synced_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (email) do update set domain = excluded.domain, name = excluded.name, status = excluded.status, warmup_status = excluded.warmup_status,
         warmup_score = excluded.warmup_score, daily_limit = excluded.daily_limit, campaigns = excluded.campaigns, synced_at = excluded.synced_at`,
    );
    for (const a of all) {
      const e = a.email.toLowerCase();
      st.run(e, e.split("@")[1], [a.first_name, a.last_name].filter(Boolean).join(" ") || null, a.status ?? null, a.warmup_status ?? null, a.stat_warmup_score ?? null, a.daily_limit ?? null, JSON.stringify(inCamp.get(e) || []), now());
    }
  });
  loadOwnAddresses(db);
  return all.length;
}

export function loadOwnAddresses(db: DatabaseSync) {
  setOwnAddresses((db.prepare("select email from mailboxes").all() as { email: string }[]).map((r) => r.email));
}

// ue_type: 1 campaign step sent, 2 received, 3 sent by hand, 4 scheduled (skipped).
export async function syncEmails(db: DatabaseSync, since: string | null, log: (s: string) => void = () => {}, opts: { type?: "received" | "manual"; maxPages?: number } = {}) {
  let replies = 0,
    changes = 0,
    pages = 0,
    newest = since;
  let sa: string | undefined;
  const from = since ? new Date(new Date(since).getTime() - 3600_000).toISOString() : null;
  do {
    const q = `limit=100&sort_order=asc${opts.type ? `&email_type=${opts.type}` : ""}${from ? `&min_timestamp_created=${encodeURIComponent(from)}` : ""}${sa ? `&starting_after=${sa}` : ""}`;
    const j = await api(`/emails?${q}`).catch((e) => (log(String(e)), null));
    if (!j) break;
    transaction(db, () => {
      for (const e of j.items) {
        if (e.ue_type === 4) continue;
        // Instantly logs Ishaan's own Gmail answers in the thread as "received"; they're his.
        const dir = e.ue_type === 2 && !isOwnEmail(e.from_address_email) ? "in" : "out";
        const r = personForEmail(db, e);
        if (!r) continue;
        const at = e.timestamp_email || e.timestamp_created;
        const fresh = addTouch(db, r.person_id, {
          at,
          channel: "email",
          dir,
          subject: e.subject,
          body: (e.body?.text || htmlToText(e.body?.html) || e.content_preview || "").slice(0, 6000),
          ref: `instantly:${e.id}`,
          data: {
            mailbox: e.eaccount,
            campaign: e.campaign_id,
            thread: e.thread_id,
            kind: e.ue_type === 1 ? "step" : e.ue_type === 3 ? "manual" : "reply",
            step: e.step ?? null,
            lead: normEmail(e.lead),
            from: normEmail(e.from_address_email),
            mid: e.message_id ?? null,
          },
        });
        // Leads get moved out of campaigns after they reply; keep the link to where it came from.
        if (e.campaign_id)
          db.prepare(
            `insert or ignore into memberships (person_id, kind, ref_id, state, at)
             select ?, 'campaign', id, ?, ? from campaigns where id = ?`,
          ).run(r.person_id, dir === "in" ? "Replied" : "Sending", at, e.campaign_id);
        if (fresh && dir === "in") {
          replies++;
          if (autoStatus(db, r.person_id, "replied", at)) changes++;
        }
        if (!newest || e.timestamp_created > newest) newest = e.timestamp_created;
      }
      // Only the full pass moves the history checkpoint; the replies-only pass does not.
      if (newest && !opts.type) db.prepare("insert into app_state (key, value) values ('emails_synced_to', ?) on conflict (key) do update set value = excluded.value").run(newest);
    });
    sa = j.next_starting_after;
    if (++pages % 50 === 0) log(`emails: ${pages * 100} read`);
  } while (sa && (!opts.maxPages || pages < opts.maxPages));
  changes += reclassifyReplies(db, newPart).optOuts;
  return { replies, changes, pages };
}

// Is a reply from \`other\` the lead themself (new address) rather than a colleague
// answering for them? Same mailbox name, their name in it, or a record with their name.
function samePerson(db: DatabaseSync, personId: number, lead: string, other: string) {
  if (/onmicrosoft\.com$|noreply|no-reply|mailer-daemon|postmaster|canned\.response|validate-mail|bounce/i.test(other)) return false;
  const p = db.prepare("select full_name, first_name, last_name from people where id = ?").get(personId) as { full_name: string; first_name: string | null; last_name: string | null };
  const local = other.split("@")[0].replace(/[^a-z]/g, "");
  if (local && local === lead.split("@")[0].replace(/[^a-z]/g, "")) return true;
  const parts = [p.first_name, p.last_name, ...p.full_name.split(/\s+/)].filter((x): x is string => !!x).map((x) => x.toLowerCase().replace(/[^a-z]/g, "")).filter((x) => x.length >= 3);
  if (parts.some((x) => local.includes(x))) return true;
  const O = db.prepare("select p.full_name from identities i join people p on p.id = i.person_id where i.kind = 'email' and i.value = ?").get(other) as { full_name: string } | undefined;
  return Boolean(O && O.full_name.toLowerCase() === p.full_name.toLowerCase());
}

// The thread belongs to the lead we emailed, even when they answer from another
// address. That other address joins the same person (merging a duplicate record).
function personForEmail(db: DatabaseSync, e: any): { person_id: number } | null {
  const find = (v: string | null) =>
    v ? ((db.prepare("select person_id from identities where kind = 'email' and value = ?").get(v) as { person_id: number } | undefined) ?? null) : null;
  const lead = normEmail(e.lead);
  if (!lead || isOwnEmail(lead)) return null;
  const other = normEmail(e.ue_type === 2 ? e.from_address_email : String(e.to_address_email_list || "").split(",")[0]);
  // Their display name from the reply beats a name made from the address.
  const shown = e.ue_type === 2 ? (Array.isArray(e.from_address_json) ? e.from_address_json[0]?.name : null) : null;
  const fullName = shown && !/@/.test(shown) && /\s/.test(shown.trim()) && normEmail(e.from_address_email) === lead ? shown.trim() : undefined;
  let L = find(lead);
  if (!L || fullName) {
    const id = upsertPerson(db, { email: lead, full_name: fullName });
    L = id == null ? null : { person_id: id };
  }
  if (!L) return null;
  // A reply from another address joins this person only when that address is
  // theirs alone: never one of Ishaan's own, and never someone already in a campaign.
  if (other && other !== lead && !isOwnEmail(other) && samePerson(db, L.person_id, lead, other)) {
    const O = find(other);
    if (!O) db.prepare("insert or ignore into identities (kind, value, person_id) values ('email', ?, ?)").run(other, L.person_id);
    else if (O.person_id !== L.person_id) {
      const busy = db.prepare("select 1 from memberships where person_id = ? and kind = 'campaign' limit 1").get(O.person_id);
      if (!busy) mergePeople(db, L.person_id, O.person_id);
    }
  }
  return L;
}

// Full email history for one person, pulled when their row is opened.
export async function pullPersonEmails(db: DatabaseSync, personId: number, emails: string[]) {
  const items: any[] = [];
  for (const em of emails.filter((x) => !isOwnEmail(x)).slice(0, 4)) items.push(...((await api(`/emails?search=${encodeURIComponent(em)}&limit=100`)).items ?? []));
  transaction(db, () => {
    for (const e of items) {
      // Same rule as syncEmails: Ishaan's own answers logged as "received" are his.
      const dir = e.ue_type === 2 && !isOwnEmail(e.from_address_email) ? "in" : "out";
      addTouch(db, personId, {
        at: e.timestamp_email || e.timestamp_created,
        channel: "email",
        dir,
        subject: e.subject,
        body: (e.body?.text || htmlToText(e.body?.html) || e.content_preview || "").slice(0, 6000),
        ref: `instantly:${e.id}`,
        data: { mailbox: e.eaccount, campaign: e.campaign_id, thread: e.thread_id },
      });
    }
  });
  return items.length;
}

// Sends a reply in the person's latest Instantly thread, from the mailbox that thread used.
export async function sendInstantlyReply(db: DatabaseSync, personId: number, text: string, html: string) {
  const last = db
    .prepare(`select ref, subject, data from touches where person_id = ? and ref like 'instantly:%' order by (dir = 'in') desc, at desc limit 1`)
    .get(personId) as { ref: string; subject: string | null; data: string } | undefined;
  if (!last) throw new Error("No Instantly thread with this person yet");
  const data = JSON.parse(last.data || "{}");
  const subject = last.subject ? (/^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`) : "Re:";
  const j = await api("/emails/reply", { method: "POST", body: { reply_to_uuid: last.ref.slice("instantly:".length), eaccount: data.mailbox, subject, body: { text, html } } });
  addTouch(db, personId, { at: new Date().toISOString(), channel: "email", dir: "out", subject, body: text, ref: `instantly:${j.id ?? `sent-${Date.now()}`}`, data: { mailbox: data.mailbox, thread: data.thread, kind: "manual" } });
  return { mailbox: data.mailbox as string, subject };
}

// Who a reply would come from, shown before sending.
export function replyRoute(db: DatabaseSync, personId: number) {
  const last = db
    .prepare(`select subject, data from touches where person_id = ? and ref like 'instantly:%' order by (dir = 'in') desc, at desc limit 1`)
    .get(personId) as { subject: string | null; data: string } | undefined;
  if (!last) return null;
  const data = JSON.parse(last.data || "{}");
  return { mailbox: data.mailbox as string, subject: last.subject ? (/^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`) : "" };
}

// Every reply people sent and every reply written by hand: a few thousand emails,
// so conversations are complete within minutes even while bulk history loads.
export async function syncReplies(db: DatabaseSync, log: (s: string) => void = () => {}) {
  loadOwnAddresses(db);
  const since = db.prepare("select value from app_state where key = 'replies_synced_to'").get() as { value: string } | undefined;
  const started = new Date().toISOString();
  let replies = 0;
  for (const type of ["received", "manual"] as const) replies += (await syncEmails(db, since?.value ?? null, log, { type })).replies;
  db.prepare("insert into app_state (key, value) values ('replies_synced_to', ?) on conflict (key) do update set value = excluded.value").run(started);
  return replies;
}

// The quick pass: replies first, then up to 150 pages of history (about 8 minutes at Instantly's limit).
export async function syncRecent(db: DatabaseSync, log: (s: string) => void = () => {}) {
  loadOwnAddresses(db);
  await syncReplies(db, log);
  const since = db.prepare("select value from app_state where key = 'emails_synced_to'").get() as { value: string } | undefined;
  const r = await syncEmails(db, since?.value ?? null, log, { maxPages: 150 });
  db.prepare("insert into app_state (key, value) values ('instantly_synced_at', ?) on conflict (key) do update set value = excluded.value").run(now());
  return r;
}
