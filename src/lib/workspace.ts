import type { DatabaseSync } from "node:sqlite";
import { now, plain, transaction } from "./db.ts";

// Workspaces keep a client's stakeholders, follow-ups and project notes apart from the
// TechBrig outreach data. TechBrig is everything else in the app; other workspaces live in
// these three tables only, so nothing here touches campaigns, the Ready queue or statuses.
export { WORKSPACES, wsMeta } from "./workspaces-meta.ts";
import { WORKSPACES } from "./workspaces-meta.ts";
export type WorkspaceId = (typeof WORKSPACES)[number]["id"];
export const isWorkspace = (id: string): id is Exclude<WorkspaceId, "techbrig"> => WORKSPACES.some((w) => w.id === id && w.id !== "techbrig");

// Tables: ws_people, ws_items, ws_docs (created in db.ts MIGRATIONS).

// The mailbox each workspace writes from (Gmail links open in that account).
export const MAILBOX: Record<string, string> = { client: "second-inbox@example.com", events: "ishaan@techbrig.co" };

export const PROJECTS: Record<string, { id: string; label: string }[]> = {
  client: [
    { id: "alpha", label: "Project Alpha" },
    { id: "beta", label: "Project Beta" },
    { id: "gamma", label: "Project Gamma" },
    { id: "all", label: "All projects" },
  ],
  // Two event series; "all" is for sponsors and venues that fit both.
  events: [
    { id: "operators", label: "Operators & investors" },
    { id: "builders", label: "Builders & creatives" },
    { id: "all", label: "Both series" },
  ],
};
export const projectLabel = (ws: string, id: string | null | undefined) => PROJECTS[ws]?.find((p) => p.id === id)?.label ?? id ?? "";

export const KINDS = [
  { id: "reply", label: "Reply to", hint: "they are waiting on you" },
  { id: "action", label: "To do", hint: "things you said you would do" },
  { id: "follow_up", label: "Follow up", hint: "you are waiting on them" },
  { id: "check_in", label: "Check in", hint: "adoption: are they using it, what is in the way" },
] as const;
export type Kind = (typeof KINDS)[number]["id"];

export type WsPerson = {
  workspace: string; key: string; name: string; email: string | null; org: string | null; project: string | null; role: string | null;
  cadence_days: number | null; last_contact_at: string | null; last_contact: string | null; note: string | null; updated_at: string | null;
  // Structured fields as JSON (Events: type, stage, cash tier, category, evidence, capacity, minimum).
  data: string | null;
};
export type WsItem = {
  id: number; workspace: string; project: string | null; kind: Kind; person_key: string | null; title: string; detail: string | null;
  due: string | null; source: string | null; link: string | null; channel: string | null; draft: string | null; draft_to: string | null;
  draft_cc: string | null; draft_subject: string | null; gmail_draft_id: string | null; status: string; snooze_until: string | null;
  created_at: string; updated_at: string; done_at: string | null;
  person?: WsPerson | null; virtual?: boolean;
};
export type WsDoc = { workspace: string; slug: string; project: string | null; title: string; body: string; updated_at: string };

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => new Date(new Date(iso).getTime() + n * 86400000).toISOString().slice(0, 10);

export function wsPeople(db: DatabaseSync, ws: string) {
  return plain<WsPerson>(db.prepare("select * from ws_people where workspace = ? order by project, name").all(ws));
}

export function upsertWsPerson(db: DatabaseSync, ws: string, input: Omit<Partial<WsPerson>, "data"> & { key: string; name?: string; data?: Record<string, unknown> | string | null }) {
  const cur = db.prepare("select * from ws_people where workspace = ? and key = ?").get(ws, input.key) as WsPerson | undefined;
  // data merges key by key, so a stage change keeps the research fields.
  const given = typeof input.data === "string" ? JSON.parse(input.data) : input.data;
  const data = given === undefined ? cur?.data ?? null : given === null ? null : JSON.stringify({ ...(cur?.data ? JSON.parse(cur.data) : {}), ...given });
  const p = { ...input, data };
  const m = { ...(cur ?? {}), ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) } as WsPerson;
  if (!m.name) throw new Error(`name is required for a new person (${p.key})`);
  db.prepare(
    `insert into ws_people (workspace, key, name, email, org, project, role, cadence_days, last_contact_at, last_contact, note, data, updated_at)
     values (?,?,?,?,?,?,?,?,?,?,?,?,?)
     on conflict (workspace, key) do update set name=excluded.name, email=excluded.email, org=excluded.org, project=excluded.project,
       role=excluded.role, cadence_days=excluded.cadence_days, last_contact_at=excluded.last_contact_at, last_contact=excluded.last_contact,
       note=excluded.note, data=excluded.data, updated_at=excluded.updated_at`,
  ).run(ws, m.key, m.name, m.email ?? null, m.org ?? null, m.project ?? null, m.role ?? null, m.cadence_days ?? null,
    m.last_contact_at ?? null, m.last_contact ?? null, m.note ?? null, m.data ?? null, now());
  return m.key;
}

export function removeWsPerson(db: DatabaseSync, ws: string, key: string) {
  return Number(db.prepare("delete from ws_people where workspace = ? and key = ?").run(ws, key).changes) > 0;
}

// A contact moves the clock: the check-in for that person waits another cadence.
export function touchWsPerson(db: DatabaseSync, ws: string, key: string, at: string, what?: string) {
  const cur = db.prepare("select last_contact_at from ws_people where workspace = ? and key = ?").get(ws, key) as { last_contact_at: string | null } | undefined;
  if (!cur) throw new Error(`unknown person ${key}`);
  if (cur.last_contact_at && cur.last_contact_at >= at) return false;
  db.prepare("update ws_people set last_contact_at = ?, last_contact = coalesce(?, last_contact), updated_at = ? where workspace = ? and key = ?").run(at, what ?? null, now(), ws, key);
  return true;
}

type ItemInput = Partial<Omit<WsItem, "id" | "workspace" | "created_at" | "updated_at">> & { id?: number; title?: string; kind?: Kind };

// Add or update an item. With a source, the same source never makes a second row; a done
// item with that source is left alone unless reopen is set, so a daily run cannot undo Ishaan.
export function upsertWsItem(db: DatabaseSync, ws: string, it: ItemInput, opts: { reopen?: boolean } = {}) {
  const t = now();
  const cur = (it.id
    ? db.prepare("select * from ws_items where workspace = ? and id = ?").get(ws, it.id)
    : it.source
      ? db.prepare("select * from ws_items where workspace = ? and source = ?").get(ws, it.source)
      : undefined) as WsItem | undefined;
  if (cur) {
    if (cur.status === "done" && !opts.reopen && it.status === undefined) return { id: cur.id, created: false, skipped: "done" as const };
    const m = { ...cur, ...Object.fromEntries(Object.entries(it).filter(([, v]) => v !== undefined)) } as WsItem;
    db.prepare(
      `update ws_items set project=?, kind=?, person_key=?, title=?, detail=?, due=?, source=?, link=?, channel=?, draft=?, draft_to=?, draft_cc=?,
        draft_subject=?, gmail_draft_id=?, status=?, snooze_until=?, updated_at=?, done_at=? where id=?`,
    ).run(m.project ?? null, m.kind, m.person_key ?? null, m.title, m.detail ?? null, m.due ?? null, m.source ?? null, m.link ?? null,
      m.channel ?? null, m.draft ?? null, m.draft_to ?? null, m.draft_cc ?? null, m.draft_subject ?? null, m.gmail_draft_id ?? null,
      m.status, m.snooze_until ?? null, t, m.status === "done" ? (cur.done_at ?? t) : null, cur.id);
    return { id: cur.id, created: false };
  }
  if (!it.title || !it.kind) throw new Error("title and kind are required for a new item");
  const r = db.prepare(
    `insert into ws_items (workspace, project, kind, person_key, title, detail, due, source, link, channel, draft, draft_to, draft_cc, draft_subject,
      gmail_draft_id, status, snooze_until, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(ws, it.project ?? null, it.kind, it.person_key ?? null, it.title, it.detail ?? null, it.due ?? null, it.source ?? null, it.link ?? null,
    it.channel ?? null, it.draft ?? null, it.draft_to ?? null, it.draft_cc ?? null, it.draft_subject ?? null, it.gmail_draft_id ?? null,
    it.status ?? "open", it.snooze_until ?? null, t, t);
  return { id: Number(r.lastInsertRowid), created: true };
}

export function setItemStatus(db: DatabaseSync, ws: string, ids: number[], status: "open" | "done" | "snoozed", snoozeDays?: number) {
  const t = now();
  const until = status === "snoozed" ? addDays(t, snoozeDays ?? 3) : null;
  const st = db.prepare("update ws_items set status = ?, snooze_until = ?, done_at = ?, updated_at = ? where workspace = ? and id = ?");
  transaction(db, () => ids.forEach((id) => st.run(status, until, status === "done" ? t : null, t, ws, id)));
}

// Snoozes wake up on their date. Called on every read.
function wake(db: DatabaseSync, ws: string) {
  db.prepare("update ws_items set status = 'open', snooze_until = null, updated_at = ? where workspace = ? and status = 'snoozed' and snooze_until <= ?").run(now(), ws, today());
}

// Check-ins are not stored until someone writes one: anyone whose cadence has run out since
// the last contact shows up as a virtual check-in, unless an open item for them already exists.
function dueCheckIns(people: WsPerson[], open: WsItem[]): WsItem[] {
  const busy = new Set(open.filter((i) => i.person_key).map((i) => i.person_key));
  const t = today();
  return people
    .filter((p) => p.cadence_days && !busy.has(p.key) && (!p.last_contact_at || addDays(p.last_contact_at, p.cadence_days) <= t))
    .map((p, n) => ({
      id: -1 - n, workspace: p.workspace, project: p.project, kind: "check_in" as Kind, person_key: p.key,
      title: `Check in with ${p.name.replace(/^Dr /, "Dr. ")}`, detail: p.note, due: p.last_contact_at ? addDays(p.last_contact_at, p.cadence_days!) : null,
      source: null, link: null, channel: "email", draft: null, draft_to: p.email, draft_cc: null, draft_subject: null, gmail_draft_id: null,
      status: "open", snooze_until: null, created_at: t, updated_at: t, done_at: null, person: p, virtual: true,
    }));
}

export function wsToday(db: DatabaseSync, ws: string, project?: string) {
  wake(db, ws);
  const people = wsPeople(db, ws);
  const byKey = new Map(people.map((p) => [p.key, p]));
  let open = plain<WsItem>(db.prepare("select * from ws_items where workspace = ? and status = 'open' order by coalesce(due, '9999'), created_at").all(ws));
  open = open.map((i) => ({ ...i, person: i.person_key ? byKey.get(i.person_key) ?? null : null }));
  const snoozed = plain<WsItem>(db.prepare("select * from ws_items where workspace = ? and status = 'snoozed' order by snooze_until").all(ws));
  const checks = dueCheckIns(people, [...open, ...snoozed]);
  const all = [...open, ...checks].filter((i) => !project || i.project === project || i.project === "all");
  const done = plain<WsItem>(db.prepare("select * from ws_items where workspace = ? and status = 'done' and done_at >= ? order by done_at desc").all(ws, addDays(now(), -7)));
  return { items: all, snoozed, done, people };
}

export function wsCounts(db: DatabaseSync, ws: string) {
  const { items } = wsToday(db, ws);
  const n = (k: Kind) => items.filter((i) => i.kind === k).length;
  return { total: items.length, reply: n("reply"), action: n("action"), follow_up: n("follow_up"), check_in: n("check_in"), people: wsPeople(db, ws).length };
}

export function wsDocs(db: DatabaseSync, ws: string) {
  return plain<WsDoc>(db.prepare("select * from ws_docs where workspace = ? order by case slug when 'readme' then 0 else 1 end, title").all(ws));
}

export function setWsDoc(db: DatabaseSync, ws: string, d: { slug: string; title: string; body: string; project?: string | null }) {
  db.prepare(
    `insert into ws_docs (workspace, slug, project, title, body, updated_at) values (?,?,?,?,?,?)
     on conflict (workspace, slug) do update set project=excluded.project, title=excluded.title, body=excluded.body, updated_at=excluded.updated_at`,
  ).run(ws, d.slug, d.project ?? null, d.title, d.body, now());
}

export type WsImport = {
  people?: Parameters<typeof upsertWsPerson>[2][];
  docs?: { slug: string; title: string; body: string; project?: string | null }[];
  items?: Parameters<typeof upsertWsItem>[2][];
};

// One-shot load of a workspace (people, notes, items). Safe to repeat: people and notes are
// replaced, items dedupe on source, and anything already done stays done.
export function importWorkspace(db: DatabaseSync, ws: string, data: WsImport) {
  const out = { people: 0, docs: 0, items_added: 0, items_updated: 0, items_kept_done: 0 };
  transaction(db, () => {
    for (const p of data.people ?? []) {
      upsertWsPerson(db, ws, p);
      out.people++;
    }
    for (const d of data.docs ?? []) {
      setWsDoc(db, ws, d);
      out.docs++;
    }
    for (const it of data.items ?? []) {
      const r = upsertWsItem(db, ws, it);
      if ("skipped" in r) out.items_kept_done++;
      else if (r.created) out.items_added++;
      else out.items_updated++;
    }
  });
  return out;
}
