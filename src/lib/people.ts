import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.ts";
import type { Status } from "./constants.ts";
export { STATUSES, WHO, statusLabel, type Status } from "./constants.ts";

// Automatic updates only move people forward along this line.
const RANK: Record<string, number> = { new: 0, in_campaign: 1, contacted: 2, replied: 3, interested: 4, meeting: 5, client: 6 };
const STOPS = new Set(["pass", "bounced", "unsubscribed", "later"]);


// Ishaan's own addresses: every Instantly mailbox (loaded from the mailboxes table by
// loadOwnAddresses), the techbrig.co domain and OWN_EMAILS. Never a contact's identity.
const OWN = new Set<string>();
const OWN_DOMAINS = new Set<string>(["techbrig.co"]);
for (const e of (process.env.OWN_EMAILS || "second-inbox@example.com,personal@example.com").split(",")) if (e.trim()) OWN.add(e.trim().toLowerCase());
export function setOwnAddresses(emails: string[]) {
  for (const e of emails) {
    const v = e.toLowerCase();
    OWN.add(v);
    OWN_DOMAINS.add(v.split("@")[1]);
  }
}
export const isOwnEmail = (e?: string | null) => {
  const v = String(e || "").trim().toLowerCase();
  return OWN.has(v) || OWN_DOMAINS.has(v.split("@")[1] || "");
};

export function normEmail(e?: string | null) {
  const v = (e || "").trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
}

// Every LinkedIn form we see (/in/x, linkedin.com/in/in/x, with query strings) becomes one slug.
// Only a real profile path counts (".../in/<slug>"). Bare words people type into
// sign-up forms ("na", "company", their name) are not profiles and never match anyone.
export function liSlug(u?: string | null) {
  if (!u) return null;
  let v: string;
  try {
    v = decodeURIComponent(String(u).trim()).toLowerCase();
  } catch {
    v = String(u).trim().toLowerCase();
  }
  v = v.replace(/[?#].*$/, "").replace(/\/+$/, "");
  const m = v.match(/(?:^|\/)in\/(?:in\/)?([^/\s]+)$/) ?? v.match(/(?:^|\/)in\/(?:in\/)?([^/\s]+)\//);
  const slug = m?.[1];
  if (!slug || slug.length < 3 || /^(in|company|feed|pub|profile|me|na|n\/a|none|linkedin)$/.test(slug)) return null;
  return slug === "ishaanndas" ? null : slug;
}

// Addresses that belong to a mail or calendar system, not a person. Luma's calendar
// address is the organizer on every Luma event, so linking it to one guest once put
// 130 unrelated events on her record.
const SYSTEM = /onmicrosoft\.com$|noreply|no-reply|do-not-reply|mailer-daemon|postmaster|canned\.response|validate-mail|bounce|privaterelay\.appleid\.com$|^calendar-invite@|^calendar-notification@|^(calendar|invites?|notifications?|events?|hello|support|team)@(lu\.ma|luma\.com|calendly\.com|cal\.com|eventbrite\.com|partiful\.com)$|calendar\.google\.com$|@calendar\.luma\.com$/i;
export const isSystemEmail = (e: string | null | undefined) => Boolean(e && SYSTEM.test(e));

export type PersonInput = {
  email?: string | null;
  emails?: (string | null | undefined)[];
  linkedin?: string | null;
  ids?: { kind: string; value: string | null | undefined }[];
  full_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  company?: string | null;
  title?: string | null;
  location?: string | null;
  website?: string | null;
  who?: string | null;
};

const FILL = ["first_name", "last_name", "company", "title", "location", "website", "who"] as const;
const clean = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

// Finds a person by any identity, or creates one. Only fills blanks.
export function upsertPerson(db: DatabaseSync, p: PersonInput): number | null {
  const email = normEmail(p.email);
  const emails = ([email, ...(p.emails || []).map(normEmail)].filter(Boolean) as string[]).filter((e) => !isOwnEmail(e) && !SYSTEM.test(e));
  const slug = liSlug(p.linkedin);
  const ids: { kind: string; value: string }[] = [
    ...emails.map((value) => ({ kind: "email", value })),
    ...(slug ? [{ kind: "linkedin", value: slug }] : []),
    ...(p.ids || []).filter((i) => clean(i.value)).map((i) => ({ kind: i.kind, value: String(i.value).trim() })),
  ];
  if (!ids.length) return null;

  const find = db.prepare("select person_id from identities where kind = ? and value = ?");
  const hasEmail = db.prepare("select 1 from identities where person_id = ? and kind = 'email' limit 1");
  let id: number | null = null;
  const skip = new Set<string>();
  for (const i of ids) {
    const r = find.get(i.kind, i.value) as { person_id: number } | undefined;
    if (!r) continue;
    // An email we have never seen must not join a record that already has other
    // emails just because a LinkedIn link or source id matches: that is how strangers merge.
    if (i.kind !== "email" && emails.length && hasEmail.get(r.person_id)) {
      skip.add(`${i.kind}:${i.value}`);
      continue;
    }
    id = r.person_id;
    break;
  }

  const name =
    clean(p.full_name) || [clean(p.first_name), clean(p.last_name)].filter(Boolean).join(" ") || emails[0]?.split("@")[0] || slug || "Unknown";

  if (id == null) {
    const r = db
      .prepare(
        `insert into people (full_name, first_name, last_name, email, linkedin, company, title, location, website, who)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
      )
      .get(name, clean(p.first_name), clean(p.last_name), emails[0] ?? null, slug, clean(p.company), clean(p.title), clean(p.location), clean(p.website), clean(p.who)) as { id: number };
    id = r.id;
  } else {
    const cur = db.prepare("select * from people where id = ?").get(id) as Record<string, string | null>;
    const sets: string[] = [];
    const vals: (string | null)[] = [];
    for (const k of FILL) {
      const v = clean((p as Record<string, unknown>)[k]);
      if (v && !cur[k]) {
        sets.push(`${k} = ?`);
        vals.push(v);
      }
    }
    if (!cur.email && emails[0]) (sets.push("email = ?"), vals.push(emails[0]));
    if (!cur.linkedin && slug) (sets.push("linkedin = ?"), vals.push(slug));
    // A real name beats a placeholder made from an email or slug.
    if (clean(p.full_name) && (cur.full_name === cur.email?.split("@")[0] || cur.full_name === cur.linkedin || cur.full_name === "Unknown"))
      (sets.push("full_name = ?"), vals.push(name));
    if (sets.length) db.prepare(`update people set ${sets.join(", ")}, updated_at = ? where id = ?`).run(...vals, now(), id);
  }

  const add = db.prepare("insert or ignore into identities (kind, value, person_id) values (?, ?, ?)");
  for (const i of ids) if (!skip.has(`${i.kind}:${i.value}`)) add.run(i.kind, i.value, id);
  return id;
}

export function addMembership(db: DatabaseSync, personId: number, kind: string, refId: string, state?: string | null, at?: string | null, data?: unknown) {
  db.prepare(
    `insert into memberships (person_id, kind, ref_id, state, at, data) values (?, ?, ?, ?, ?, ?)
     on conflict (person_id, kind, ref_id) do update set state = coalesce(excluded.state, state), at = coalesce(excluded.at, at), data = coalesce(excluded.data, data)`,
  ).run(personId, kind, refId, state ?? null, at ?? null, data == null ? null : JSON.stringify(data));
}

export function addTouch(
  db: DatabaseSync,
  personId: number,
  t: { at: string; channel: string; dir: "in" | "out"; subject?: string | null; body?: string | null; ref: string; data?: unknown },
) {
  const auto = t.dir === "in" && isAutoReply(t.subject, t.body);
  const data = auto ? JSON.stringify({ ...(t.data as object), auto: true }) : t.data == null ? null : JSON.stringify(t.data);
  const seen = db.prepare("select id, body from touches where ref = ?").get(t.ref) as { id: number; body: string | null } | undefined;
  if (seen) {
    // Re-syncs repair what an earlier pass missed (an empty body, newer metadata).
    db.prepare("update touches set body = case when coalesce(body, '') = '' then ? else body end, data = coalesce(?, data) where id = ?").run(t.body ?? null, data, seen.id);
    return false;
  }
  db.prepare(`insert into touches (person_id, at, channel, dir, subject, body, ref, data) values (?, ?, ?, ?, ?, ?, ?, ?)`).run(personId, t.at, t.channel, t.dir, t.subject ?? null, t.body ?? null, t.ref, data);
  // Out-of-office and other automatic replies stay in the timeline but don't count as them writing back.
  if (!auto && t.at <= new Date().toISOString()) bumpLast(db, personId, t.at, t.dir, t.channel);
  return !auto;
}

// Two records turned out to be one person (e.g. a reply from a personal address).
// Everything moves onto keepId; blanks on keepId are filled from dropId.
export function mergePeople(db: DatabaseSync, keepId: number, dropId: number) {
  if (keepId === dropId) return;
  const k = db.prepare("select * from people where id = ?").get(keepId) as Record<string, any>;
  const d = db.prepare("select * from people where id = ?").get(dropId) as Record<string, any>;
  if (!k || !d) return;
  const fill = ["first_name", "last_name", "linkedin", "company", "title", "location", "website", "who", "note", "client_id", "client_role", "extra"];
  const sets = fill.filter((c) => !k[c] && d[c]);
  if (sets.length) db.prepare(`update people set ${sets.map((c) => `${c} = ?`).join(", ")} where id = ?`).run(...sets.map((c) => d[c]), keepId);
  if (d.starred) db.prepare("update people set starred = 1 where id = ?").run(keepId);
  if (d.status_source === "manual" && (d.status_at || "") > (k.status_at || ""))
    db.prepare("update people set status = ?, status_at = ?, status_source = 'manual' where id = ?").run(d.status, d.status_at, keepId);
  db.prepare("update identities set person_id = ? where person_id = ?").run(keepId, dropId);
  db.prepare("insert or ignore into memberships (person_id, kind, ref_id, state, at, data) select ?, kind, ref_id, state, at, data from memberships where person_id = ?").run(keepId, dropId);
  db.prepare("update touches set person_id = ? where person_id = ?").run(keepId, dropId);
  db.prepare("update search_results set person_id = ? where person_id = ?").run(keepId, dropId);
  db.prepare("delete from people where id = ?").run(dropId);
  recomputeLast(db, keepId);
}

export function recomputeLast(db: DatabaseSync, id: number) {
  db.prepare(
    `update people set
       last_in_at = (select max(at) from touches t where t.person_id = people.id and t.dir = 'in' and coalesce(json_extract(t.data, '$.auto'), 0) = 0),
       last_out_at = max(coalesce(last_out_at, ''), coalesce((select max(at) from touches t where t.person_id = people.id and t.dir = 'out' and t.at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')), '')),
       last_channel = (select channel from touches t where t.person_id = people.id and coalesce(json_extract(t.data, '$.auto'), 0) = 0 and t.at <= strftime('%Y-%m-%dT%H:%M:%fZ','now') order by at desc limit 1)
     where id = ?`,
  ).run(id);
  db.prepare("update people set last_out_at = null where id = ? and last_out_at = ''").run(id);
}

// What a real reply says about wanting more email. Read from the new part only.
export function replyIntent(text: string): "unsubscribe" | "no" | null {
  const t = text.slice(0, 400).toLowerCase();
  if (/\b(unsubscribe|remove me|remove my (email|name)|take me off|stop emailing|do not (email|contact)|don'?t (email|contact) me|opt me out|opt[- ]?out)\b|^\s*stop\s*[.!]?\s*($|\n)/.test(t)) return "unsubscribe";
  if (/\bnot interested\b|\bno,? thanks?\b|\bno thank you\b|\bwe('| a)re all set\b|^\s*(no|nope|pass)\s*[.!]?\s*$/.test(t)) return "no";
  return null;
}

// People whose latest real reply was an opt-out or a no. Never overrides a newer manual status.
export function markOptOuts(db: DatabaseSync, newPart: (b: string | null) => string) {
  const rows = db
    .prepare(
      `select t.person_id, t.at, t.body from touches t
        where t.dir = 'in' and coalesce(json_extract(t.data,'$.auto'),0) = 0 and json_extract(t.data,'$.cls') is null
          and t.at = (select max(at) from touches x where x.person_id = t.person_id and x.dir = 'in' and coalesce(json_extract(x.data,'$.auto'),0) = 0)`,
    )
    .all() as { person_id: number; at: string; body: string | null }[];
  let n = 0;
  for (const r of rows) {
    const intent = replyIntent(newPart(r.body));
    if (intent && autoStatus(db, r.person_id, intent === "unsubscribe" ? "unsubscribed" : "pass", r.at)) n++;
  }
  return n;
}

const AUTO_BODY = new RegExp(
  [
    "\\b(i am|i'm|i will be) (currently )?(out of (the )?office|away|travell?ing|on (vacation|leave|holiday|pto|maternity|paternity)|in trial)\\b",
    "out of (the )?office",
    "\\b(will|shall) (return|be back) (on|to the office)",
    "limited access to (my )?e-?mail",
    "(this|the) (e-?mail|mailbox|inbox|address) is (not|no longer) (being )?(monitored|active|in use)",
    "no longer (with|at|employed)",
    "thank you for (contacting|your (e-?mail|message|inquiry))[\\s\\S]{0,220}\\b(get back|respond|reply|as soon as)",
    "(verify|confirm) that you are (a real|human|not a)",
    "sender validation|requires that you verify",
    "(delayed|slow) (response|reply)",
    "automatic(ally)? (generated|reply|response)",
    "^\\s*_{10,}\\s*message from",
  ].join("|"),
  "i",
);

export const isAutoReply = (subject?: string | null, body?: string | null) =>
  /^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|ooo\b|autoreply|auto:|away from|undeliverable|delivery status notification|mail delivery|respuesta autom|r[ée]ponse automatique)/i.test((subject || "").trim()) ||
  AUTO_BODY.test((body || "").slice(0, 600));

// Re-reads every reply with the current rules: marks automatic ones, refreshes
// "last heard from", then applies opt-outs. Cheap enough to run on every sync.
export function reclassifyReplies(db: DatabaseSync, newPart: (b: string | null) => string) {
  const rows = db.prepare("select id, person_id, subject, body, data from touches where dir = 'in'").all() as { id: number; person_id: number; subject: string | null; body: string | null; data: string | null }[];
  const touched = new Set<number>();
  for (const r of rows) {
    const d = r.data ? JSON.parse(r.data) : {};
    if (d.cls) continue; // labelled by the classifier; its answer wins
    const auto = isAutoReply(r.subject, newPart(r.body) || r.body);
    if (Boolean(d.auto) !== auto) {
      db.prepare("update touches set data = ? where id = ?").run(JSON.stringify({ ...d, auto }), r.id);
      touched.add(r.person_id);
    }
  }
  for (const id of touched) recomputeLast(db, id);
  return { reclassified: touched.size, optOuts: markOptOuts(db, newPart) };
}

// Keeps the list columns (last in / last out) current without scanning touches.
export function bumpLast(db: DatabaseSync, personId: number, at: string | null | undefined, dir: "in" | "out", channel: string) {
  if (!at) return;
  const col = dir === "in" ? "last_in_at" : "last_out_at";
  db.prepare(
    `update people set ${col} = ?, last_channel = case when coalesce(last_in_at, '') < ? and coalesce(last_out_at, '') < ? then ? else last_channel end
     where id = ? and coalesce(${col}, '') < ?`,
  ).run(at, at, at, channel, personId, at);
}

// Automatic status change. Never overrides a newer human choice, never moves backward.
export function autoStatus(db: DatabaseSync, personId: number, next: Status, at?: string | null) {
  const cur = db.prepare("select status, status_at, status_source from people where id = ?").get(personId) as
    | { status: string; status_at: string | null; status_source: string | null }
    | undefined;
  if (!cur || cur.status === next) return false;
  const when = at || now();
  if (cur.status_source === "manual" && (cur.status_at || "") >= when) return false;
  if (STOPS.has(cur.status) && cur.status_source === "manual") return false;
  const forward = STOPS.has(next) ? next !== "later" : (RANK[next] ?? 0) > (RANK[cur.status] ?? (STOPS.has(cur.status) ? 99 : 0));
  if (!forward) return false;
  db.prepare("update people set status = ?, status_at = ?, status_source = 'auto', updated_at = ? where id = ?").run(next, when, now(), personId);
  return true;
}

export function setStatus(db: DatabaseSync, ids: number[], status: Status) {
  const st = db.prepare("update people set status = ?, status_at = ?, status_source = 'manual', updated_at = ? where id = ?");
  const t = now();
  for (const id of ids) st.run(status, t, t, id);
}

// Rough "who they are" from whatever a person told us about themselves.
export function classifyWho(...texts: (string | null | undefined)[]): string | null {
  const t = texts.filter(Boolean).join(" | ").toLowerCase();
  if (!t.trim()) return null;
  if (/\b(investor|vc\b|venture|angel|limited partner|\blp\b|private equity|family office|fund manager|general partner|principal at)/.test(t)) return "Investor";
  if (/\b(founder|co-founder|cofounder|ceo|building|stealth|owner|entrepreneur)/.test(t)) return "Founder";
  if (/\b(student|university|mba candidate|undergrad|phd|graduate student|class of)/.test(t)) return "Student";
  if (/\b(advisor|consultant|attorney|lawyer|counsel|cpa|accountant|banker|recruiter)/.test(t)) return "Advisor";
  if (/\b(engineer|developer|product|manager|director|head of|vp|operator|designer|marketing|sales|analyst|operations|cto|coo|cfo)/.test(t)) return "Operator";
  return "Other";
}

// Same person reached through two sources (a LinkedIn connection and an Instantly lead):
// identical name and company, and no conflicting work addresses. Returns merges made.
export function dedupeByNameCompany(db: DatabaseSync) {
  const groups = db
    .prepare(
      `select group_concat(id) ids from people
        where company is not null and full_name like '% %' and full_name not like '%@%'
        group by lower(trim(full_name)), lower(trim(company)) having count(*) > 1`,
    )
    .all() as { ids: string }[];
  const free = /@(gmail|yahoo|aol|hotmail|outlook|icloud|me|comcast|protonmail|live|msn)\./i;
  let merged = 0;
  for (const g of groups) {
    const ids = g.ids.split(",").map(Number);
    const domains = (id: number) =>
      new Set(((db.prepare("select value from identities where person_id = ? and kind = 'email'").all(id) as { value: string }[]).map((r) => r.value).filter((e) => !free.test(e)).map((e) => e.split("@")[1])));
    const [keep, ...rest] = ids.sort((a, b) => Number(!!db.prepare("select 1 from memberships where person_id = ? and kind = 'campaign'").get(b)) - Number(!!db.prepare("select 1 from memberships where person_id = ? and kind = 'campaign'").get(a)));
    for (const other of rest) {
      const a = domains(keep);
      const b = domains(other);
      if (a.size && b.size && ![...a].some((d) => b.has(d))) continue;
      mergePeople(db, keep, other);
      merged++;
    }
  }
  return merged;
}
