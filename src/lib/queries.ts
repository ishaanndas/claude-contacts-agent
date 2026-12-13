import "server-only";
import { getDb, plain } from "./db.ts";

export type PersonRow = {
  id: number;
  full_name: string;
  title: string | null;
  company: string | null;
  email: string | null;
  linkedin: string | null;
  website?: string | null;
  photo_url?: string | null;
  who: string | null;
  status: string;
  status_source: string | null;
  last_in_at: string | null;
  last_out_at: string | null;
  last_channel: string | null;
  starred: number;
  client_name: string | null;
  campaigns: string | null; // "name|state|id" joined by ";;"
  events: number;
  tags?: string | null; // tag ids joined by ","
};

export const VIEWS = [
  { id: "waiting", label: "Waiting on you" },
  { id: "replied", label: "Replied" },
  { id: "campaigns", label: "In campaigns" },
  { id: "connections", label: "LinkedIn" },
  { id: "starred", label: "Starred" },
  { id: "all", label: "All" },
] as const;
export type View = (typeof VIEWS)[number]["id"];

const CLOSED = "('pass','unsubscribed','bounced')";

const HAS_TAG = `exists (select 1 from tags t where t.person_id = p.id and t.tag = ? and t.source != 'removed')`;
const TAGS_COL = `(select group_concat(t.tag) from tags t where t.person_id = p.id and t.source != 'removed') as tags`;

function where(view: View, f: { q?: string; campaign?: string; status?: string; who?: string; tag?: string }) {
  const w: string[] = [];
  const a: (string | number)[] = [];
  // Last 120 days only (same window as Follow up), so old LinkedIn inbox noise doesn't bury real replies.
  if (view === "waiting")
    w.push(`p.last_in_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-120 days') and p.last_in_at > coalesce(p.last_out_at, '') and p.status not in ${CLOSED}`);
  if (view === "replied") w.push(`p.status in ('replied','interested','meeting')`);
  if (view === "campaigns") w.push(`exists (select 1 from memberships m where m.person_id = p.id and m.kind = 'campaign')`);
  if (view === "connections") w.push(`exists (select 1 from memberships m where m.person_id = p.id and m.kind = 'connection')`);
  if (view === "starred") w.push(`p.starred = 1`);
  if (f.campaign) (w.push(`exists (select 1 from memberships m where m.person_id = p.id and m.kind = 'campaign' and m.ref_id = ?)`), a.push(f.campaign));
  if (f.status) (w.push(`p.status = ?`), a.push(f.status));
  if (f.who) (w.push(`p.who = ?`), a.push(f.who));
  if (f.tag) (w.push(HAS_TAG), a.push(f.tag));
  if (f.q?.trim()) {
    const like = `%${f.q.trim().toLowerCase()}%`;
    w.push(`(lower(p.full_name) like ? or lower(coalesce(p.company,'')) like ? or lower(coalesce(p.email,'')) like ? or lower(coalesce(p.title,'')) like ?)`);
    a.push(like, like, like, like);
  }
  return { sql: w.length ? `where ${w.join(" and ")}` : "", args: a };
}

const ORDER: Record<View, string> = {
  waiting: "p.last_in_at desc",
  replied: "p.last_in_at is null, p.last_in_at desc, p.status_at desc",
  campaigns: "coalesce(p.last_out_at, '') desc",
  connections: "coalesce(p.last_in_at, p.last_out_at, '') desc, p.full_name",
  starred: "p.full_name",
  all: "max(coalesce(p.last_in_at,''), coalesce(p.last_out_at,'')) desc, p.full_name",
};

export function listPeople(view: View, f: { q?: string; campaign?: string; status?: string; who?: string; tag?: string; offset?: number; limit?: number }) {
  const db = getDb();
  const { sql, args } = where(view, f);
  const limit = Math.min(f.limit ?? 50, 200);
  const rows = db
    .prepare(
      `select p.id, p.full_name, p.photo_url, p.title, p.company, p.email, p.linkedin, p.website, p.who, p.status, p.status_source,
              p.last_in_at, p.last_out_at, p.last_channel, p.starred, c.name as client_name,
              (select group_concat(x, ';;') from (
                 select cp.name || '|' || coalesce(m.state,'') || '|' || cp.id as x
                   from memberships m join campaigns cp on cp.id = m.ref_id
                  where m.person_id = p.id and m.kind = 'campaign'
                  order by (m.state = 'Replied') desc, cp.status = 1 desc, coalesce(m.at, '') desc)) as campaigns,
              (select count(*) from memberships m where m.person_id = p.id and m.kind = 'event') as events,
              ${TAGS_COL}
         from people p left join clients c on c.id = p.client_id
         ${sql} order by ${ORDER[view]} limit ? offset ?`,
    )
    .all(...args, limit, f.offset ?? 0);
  const total = (db.prepare(`select count(*) n from people p ${sql}`).get(...args) as { n: number }).n;
  return { rows: plain<PersonRow>(rows), total };
}

export function viewCounts() {
  const db = getDb();
  const n = (view: View) => (db.prepare(`select count(*) n from people p ${where(view, {}).sql}`).get() as { n: number }).n;
  return Object.fromEntries(VIEWS.map((v) => [v.id, n(v.id)])) as Record<View, number>;
}

export function campaigns() {
  return plain<{ id: string; name: string; status: number; mailboxes: number; daily_cap: number; leads: number; synced_at: string }>(
    getDb().prepare("select * from campaigns order by status = 1 desc, leads desc").all(),
  );
}

export function personDetail(id: number) {
  const db = getDb();
  const p = db.prepare(`select p.*, c.name as client_name from people p left join clients c on c.id = p.client_id where p.id = ?`).get(id);
  if (!p) return null;
  const memberships = plain<{ kind: string; ref_id: string; state: string | null; at: string | null; data: string | null; name: string | null; event_date: string | null }>(
    db
      .prepare(
        `select m.*, coalesce(cp.name, e.name) as name, e.date as event_date from memberships m
         left join campaigns cp on m.kind = 'campaign' and cp.id = m.ref_id
         left join events e on m.kind = 'event' and e.id = m.ref_id
         where m.person_id = ? order by m.at desc`,
      )
      .all(id),
  );
  const touches = plain<{ id: number; at: string; channel: string; dir: string; subject: string | null; body: string | null; data: string | null }>(
    db.prepare("select id, at, channel, dir, subject, body, data from touches where person_id = ? order by at asc").all(id),
  );
  const ids = plain<{ kind: string; value: string }>(db.prepare("select kind, value from identities where person_id = ?").all(id));
  const tags = (db.prepare("select tag, source from tags where person_id = ? and source != 'removed' order by tag").all(id) as { tag: string; source: string }[]).map((t) => ({ ...t }));
  return { person: { ...(p as object) } as PersonRow & Record<string, any>, memberships, touches, ids, tags };
}

export function clientsWithPeople() {
  const db = getDb();
  const clients = plain<{ id: number; name: string; status: string; website: string | null; note: string | null }>(
    db.prepare("select * from clients order by status = 'active' desc, name").all(),
  );
  const people = plain<PersonRow & { client_id: number; client_role: string | null }>(
    db.prepare(`select id, full_name, title, company, email, linkedin, status, last_in_at, last_out_at, last_channel, client_id, client_role
                  from people where client_id is not null order by full_name`).all(),
  );
  return clients.map((c) => ({ ...c, people: people.filter((p) => p.client_id === c.id) }));
}

export function eventsList() {
  return plain<{ id: string; name: string; date: string | null; guests: number; checked_in: number }>(
    getDb()
      .prepare(
        `select e.*, (select count(*) from memberships m where m.kind = 'event' and m.ref_id = e.id and m.state = 'checked_in') as checked_in
           from events e order by coalesce(e.date, '9999') desc`,
      )
      .all(),
  );
}

export function eventPeople(eventId: string, who?: string) {
  const db = getDb();
  const ev = db.prepare("select * from events where id = ?").get(eventId);
  const rows = plain<PersonRow & { state: string | null }>(
    db
      .prepare(
        `select p.id, p.full_name, p.photo_url, p.title, p.company, p.email, p.linkedin, p.who, p.status, p.last_in_at, p.last_out_at, p.last_channel, p.starred, m.state,
                (select count(*) from memberships x where x.person_id = p.id and x.kind = 'event') as events
           from memberships m join people p on p.id = m.person_id
          where m.kind = 'event' and m.ref_id = ? ${who ? "and p.who = ?" : ""}
          order by (m.state = 'checked_in') desc, (m.state = 'approved') desc, p.full_name`,
      )
      .all(...(who ? [eventId, who] : [eventId])),
  );
  const byWho = plain<{ who: string | null; n: number }>(
    db.prepare(`select p.who, count(*) n from memberships m join people p on p.id = m.person_id where m.kind = 'event' and m.ref_id = ? group by 1 order by 2 desc`).all(eventId),
  );
  return { event: ev ? ({ ...(ev as object) } as { id: string; name: string; date: string | null; guests: number }) : null, rows, byWho };
}

// Everyone who came to anything, sorted by how often they show up.
export function regulars(who?: string, limit = 100) {
  return plain<PersonRow & { n: number; checked: number }>(
    getDb()
      .prepare(
        `select p.id, p.full_name, p.photo_url, p.title, p.company, p.email, p.linkedin, p.who, p.status, p.last_in_at, p.last_out_at, p.last_channel, p.starred,
                count(*) as n, sum(m.state = 'checked_in') as checked, count(*) as events
           from memberships m join people p on p.id = m.person_id
          where m.kind = 'event' and m.state in ('approved','checked_in') ${who ? "and p.who = ?" : ""}
          group by p.id order by n desc, checked desc limit ?`,
      )
      .all(...(who ? [who, limit] : [limit])),
  );
}

export function searchesList() {
  return plain<{ id: number; title: string; source: string; count: number; created_by: string | null; created_at: string; saved: number }>(
    getDb()
      .prepare(`select s.*, (select count(*) from search_results r where r.search_id = s.id and r.person_id is not null) as saved from searches s order by created_at desc`)
      .all(),
  );
}

export function searchDetail(id: number) {
  const db = getDb();
  const s = db.prepare("select * from searches where id = ?").get(id);
  if (!s) return null;
  const results = plain<{ idx: number; data: string; person_id: number | null }>(db.prepare("select idx, data, person_id from search_results where search_id = ? order by idx").all(id));
  // What the hub already knows about each result's company and person (free, local).
  const atCompany = db.prepare("select count(*) n from people where lower(company) = lower(?)");
  const samePerson = db.prepare("select id, full_name from people where lower(company) = lower(?) and lower(first_name) = lower(?) limit 1");
  return {
    search: { ...(s as object) } as { id: number; title: string; source: string; params: string | null; count: number; created_by: string | null; created_at: string },
    results: results.map((r) => {
      const data = JSON.parse(r.data);
      const known = data.company ? (atCompany.get(data.company) as { n: number }).n : 0;
      const match = data.company && data.first_name ? (samePerson.get(data.company, data.first_name) as { id: number; full_name: string } | undefined) : undefined;
      return { ...r, data, known, match: match ? { ...match } : null };
    }),
  };
}

export function appState(key: string) {
  return (getDb().prepare("select value from app_state where key = ?").get(key) as { value: string } | undefined)?.value ?? null;
}

export function campaignStats() {
  return plain<{ id: string; name: string; status: number; mailboxes: number; daily_cap: number | null; leads: number; synced_at: string; replied: number; sending: number; bounced: number }>(
    getDb()
      .prepare(
        `select c.*,
                sum(m.state = 'Replied') as replied,
                sum(m.state = 'Sending') as sending,
                sum(m.state = 'Bounced') as bounced
           from campaigns c left join memberships m on m.kind = 'campaign' and m.ref_id = c.id
          group by c.id
          order by c.status = 1 desc, c.leads desc`,
      )
      .all(),
  );
}

export function mailboxesByDomain() {
  const rows = plain<{ email: string; domain: string; name: string | null; status: number | null; warmup_status: number | null; warmup_score: number | null; daily_limit: number | null; campaigns: string | null }>(
    getDb().prepare("select * from mailboxes order by domain, email").all(),
  );
  const camps = getDb().prepare("select id, name, status from campaigns").all() as { id: string; name: string; status: number }[];
  const names = new Map(camps.map((c) => [c.id, c.name]));
  const active = new Set(camps.filter((c) => c.status === 1).map((c) => c.id));
  const by = new Map<string, typeof rows>();
  for (const r of rows) by.set(r.domain, [...(by.get(r.domain) ?? []), r]);
  return [...by].map(([domain, boxes]) => ({
    domain,
    boxes: boxes.map((b) => ({ ...b, campaignNames: (JSON.parse(b.campaigns || "[]") as string[]).sort((x, y) => Number(active.has(y)) - Number(active.has(x))).map((id) => names.get(id) ?? id) })),
  }));
}

export type FollowRow = PersonRow & { last_said: string | null; last_subject: string | null; nudges: number };

// Everyone to get back to, split by who wrote last (Instantly mailboxes, techbrig.co
// and Ishaan's own addresses are "you"; auto-replies never count as them writing).
//   waiting: they wrote last, in the last 120 days.
//   nudge:   you wrote last, in the last 90 days, after they really replied at some point
//            (people who never answered a cold campaign or a bulk note aren't listed).
// Closed people and clients are left out.
export function followUps(f: { q?: string; campaign?: string; status?: string; who?: string; tag?: string } = {}) {
  const db = getDb();
  const extra: string[] = [];
  const args: string[] = [];
  if (f.campaign) (extra.push(`exists (select 1 from memberships m where m.person_id = p.id and m.kind = 'campaign' and m.ref_id = ?)`), args.push(f.campaign));
  if (f.status) (extra.push(`p.status = ?`), args.push(f.status));
  if (f.who) (extra.push(`p.who = ?`), args.push(f.who));
  if (f.tag) (extra.push(HAS_TAG), args.push(f.tag));
  if (f.q?.trim()) {
    const like = `%${f.q.trim().toLowerCase()}%`;
    extra.push(`(lower(p.full_name) like ? or lower(coalesce(p.company,'')) like ? or lower(coalesce(p.email,'')) like ?)`);
    args.push(like, like, like);
  }
  const more = extra.length ? ` and ${extra.join(" and ")}` : "";
  const base = `select p.id, p.full_name, p.photo_url, p.title, p.company, p.email, p.linkedin, p.website, p.who, p.status, p.status_source, p.last_in_at, p.last_out_at, p.last_channel, p.starred,
                  c.name as client_name,
                  (select group_concat(x, ';;') from (
                     select cp.name || '|' || coalesce(m.state,'') || '|' || cp.id as x from memberships m join campaigns cp on cp.id = m.ref_id
                      where m.person_id = p.id and m.kind = 'campaign' order by (m.state = 'Replied') desc, coalesce(m.at,'') desc)) as campaigns,
                  0 as events,
                  (select body from touches t where t.person_id = p.id and t.dir = 'in' and coalesce(json_extract(t.data,'$.auto'),0) = 0 order by at desc limit 1) as last_said,
                  (select subject from touches t where t.person_id = p.id and t.dir = 'in' and coalesce(json_extract(t.data,'$.auto'),0) = 0 order by at desc limit 1) as last_subject,
                  (select count(*) from touches t where t.person_id = p.id and t.dir = 'out' and t.channel != 'meeting' and t.at > p.last_in_at
                     and t.at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')) as nudges,
                  ${TAGS_COL}
             from people p left join clients c on c.id = p.client_id
            where p.last_in_at is not null and p.status not in ('pass','unsubscribed','bounced','client','later')${more}
              and not exists (select 1 from touches m where m.person_id = p.id and m.channel = 'meeting' and m.at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
  const waiting = plain<FollowRow>(
    db.prepare(`${base} and p.last_in_at > coalesce(p.last_out_at,'') and p.last_in_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-120 days') order by p.last_in_at asc`).all(...args),
  );
  const nudge = plain<FollowRow>(
    db
      .prepare(
        `${base} and p.last_out_at > p.last_in_at
           and p.last_out_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days')
         order by p.last_out_at desc`,
      )
      .all(...args),
  );
  const upcoming = plain<FollowRow & { meeting_at: string; meeting_title: string | null }>(
    db
      .prepare(
        `select p.id, p.full_name, p.photo_url, p.title, p.company, p.email, p.linkedin, p.who, p.status, p.status_source, p.last_in_at, p.last_out_at, p.last_channel, p.starred,
                null as client_name, null as campaigns, 0 as events, null as last_said, null as last_subject, 0 as nudges,
                m.at as meeting_at, m.subject as meeting_title
           from touches m join people p on p.id = m.person_id
          where m.channel = 'meeting' and m.at > strftime('%Y-%m-%dT%H:%M:%fZ','now')${more}
          group by p.id order by min(m.at) asc`,
      )
      .all(...args),
  );
  const later = plain<FollowRow>(
    db
      .prepare(
        `select p.id, p.full_name, p.photo_url, p.title, p.company, p.email, p.linkedin, p.who, p.status, p.status_source, p.last_in_at, p.last_out_at, p.last_channel, p.starred,
                null as client_name, null as campaigns, 0 as events,
                (select body from touches t where t.person_id = p.id and t.dir = 'in' and coalesce(json_extract(t.data,'$.auto'),0) = 0 order by at desc limit 1) as last_said,
                null as last_subject, 0 as nudges
           from people p where p.status = 'later'${more} order by p.status_at asc`,
      )
      .all(...args),
  );
  return { waiting, nudge, upcoming, later };
}
