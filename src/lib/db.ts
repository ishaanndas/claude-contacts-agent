import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";

// One SQLite file. Locally ./data; on Railway DATA_DIR points at the volume.
export const DATA_DIR = process.env.DATA_DIR || join(process.cwd(), "data");
export const DB_PATH = join(DATA_DIR, "hub.db");
// Snapshot shipped with the deploy, copied in only when the volume is empty.
// Gzipped because the deploy upload drops large files.
const SEED_DB = join(process.cwd(), "seed", "hub.db.gz");
const BACKUP_DIR = join(DATA_DIR, "backups");
const KEEP_BACKUPS = 30;

// Durability rules:
//  * Imports fill blanks on people; they never overwrite status, note, who or
//    client fields a person has set (see upsertPerson).
//  * status_source = 'manual' means a human chose it; automatic rules only move
//    a status forward when the signal is newer than that choice.
const SCHEMA = `
create table people (
  id             integer primary key,
  full_name      text not null,
  first_name     text,
  last_name      text,
  email          text,
  linkedin       text,
  company        text,
  title          text,
  location       text,
  website        text,
  who            text,
  status         text not null default 'new',
  status_at      text,
  status_source  text,
  note           text,
  client_id      integer references clients(id) on delete set null,
  client_role    text,
  last_out_at    text,
  last_in_at     text,
  last_channel   text,
  starred        integer not null default 0,
  extra          text,
  created_at     text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index people_status_idx on people (status);
create index people_client_idx on people (client_id);
create index people_last_in_idx on people (last_in_at);
create index people_name_idx on people (full_name);

-- Every way we know a person: email, linkedin slug, luma user id, instantly lead id.
create table identities (
  kind       text not null,
  value      text not null,
  person_id  integer not null references people(id) on delete cascade,
  primary key (kind, value)
);
create index identities_person_idx on identities (person_id);

-- Where a person sits: a campaign, an event, a LinkedIn connection, a saved search.
create table memberships (
  person_id  integer not null references people(id) on delete cascade,
  kind       text not null,
  ref_id     text not null,
  state      text,
  at         text,
  data       text,
  primary key (person_id, kind, ref_id)
);
create index memberships_ref_idx on memberships (kind, ref_id);

-- One row per message or contact, from any channel.
create table touches (
  id         integer primary key,
  person_id  integer not null references people(id) on delete cascade,
  at         text not null,
  channel    text not null,
  dir        text not null,
  subject    text,
  body       text,
  ref        text unique,
  data       text
);
create index touches_person_idx on touches (person_id, at);

create table campaigns (
  id         text primary key,
  name       text not null,
  status     integer,
  mailboxes  integer,
  daily_cap  integer,
  leads      integer,
  synced_at  text
);

create table events (
  id         text primary key,
  name       text not null,
  date       text,
  guests     integer
);

create table clients (
  id          integer primary key,
  name        text not null unique,
  status      text not null default 'active',
  website     text,
  note        text,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table searches (
  id          integer primary key,
  title       text not null,
  source      text not null,
  params      text,
  count       integer not null default 0,
  created_by  text,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table search_results (
  search_id  integer not null references searches(id) on delete cascade,
  idx        integer not null,
  data       text not null,
  person_id  integer references people(id) on delete set null,
  primary key (search_id, idx)
);

create table app_state (key text primary key, value text);
`;

// Added after the first deploy; safe to run on every start.
const MIGRATIONS = `
-- Events imported from a Luma export carry no date; these three are on Ishaan's calendar.
update events set date = '2026-09-13' where id = 'luma-claude-in-finance-nyc' and date is null;
update events set date = '2026-08-12' where id = 'luma-founders-investors-mocktails-legal-ama' and date is null;
update events set date = '2026-09-18' where id = 'luma-founders-makers-coworking-mocktails' and date is null;

-- A web-research profile of one person (lib/research.ts), shown at the top of the panel.
create table if not exists person_research (
  person_id   integer primary key references people(id) on delete cascade,
  data        text not null,
  model       text,
  cost_usd    real,
  searches    integer,
  trigger     text,
  created_at  text not null
);
-- Personal notes to an event's guests (lib/event-notes.ts), reviewed under Ready to send > Event.
-- Apart from ready_state so a guest note never replaces someone's follow-up draft.
create table if not exists event_notes (
  person_id      integer not null references people(id) on delete cascade,
  event_id       text not null,
  grp            text not null default 'guest',
  email          text,
  subject        text,
  draft          text,
  angle          text,
  meet           text,
  context        text,
  checked        integer not null default 0,
  status         text not null default 'draft',
  draft_by       text,
  sent_at        text,
  sent_detail    text,
  updated_at     text,
  primary key (person_id, event_id)
);
create table if not exists mailboxes (
  email          text primary key,
  domain         text not null,
  name           text,
  status         integer,
  warmup_status  integer,
  warmup_score   integer,
  daily_limit    integer,
  campaigns      text,
  synced_at      text
);
create table if not exists tags (
  person_id      integer not null references people(id) on delete cascade,
  tag            text not null,
  source         text not null default 'auto',
  primary key (person_id, tag)
);
create index if not exists tags_tag_idx on tags (tag);
-- Ready to send: one row per person with a saved draft, a tick, a skip or a snooze.
-- basis = the latest message when the draft was saved; a newer message makes it stale.
create table if not exists ready_state (
  person_id      integer primary key references people(id) on delete cascade,
  draft          text,
  draft_by       text,
  draft_at       text,
  basis          text,
  checked        integer,
  skip_until     text,
  snooze_until   text,
  held_at        text,
  updated_at     text
);
-- Every send from the Ready page or the MCP send_ready tool.
create table if not exists ready_sends (
  id             integer primary key,
  person_id      integer not null,
  at             text not null,
  lane           text,
  step           integer,
  via            text,
  mailbox        text,
  subject        text,
  cc             text,
  to_addr        text,
  body           text,
  status         text not null,
  error          text,
  email_id       text,
  by             text
);
create index if not exists ready_sends_person_idx on ready_sends (person_id, at);
create table if not exists mail_accounts (
  email          text primary key,
  refresh_token  text not null,
  access_token   text,
  expires_at     integer,
  synced_at      text,
  last_error     text,
  created_at     text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- Workspaces (lib/workspace.ts): a client's stakeholders, follow-ups and notes, apart from TechBrig.
create table if not exists ws_people (
  workspace        text not null,
  key              text not null,
  name             text not null,
  email            text,
  org              text,
  project          text,
  role             text,
  cadence_days     integer,
  last_contact_at  text,
  last_contact     text,
  note             text,
  updated_at       text,
  primary key (workspace, key)
);
-- kind: reply (they are waiting on Ishaan), follow_up (Ishaan is waiting on them),
-- check_in (adoption check-in), action (something Ishaan has to do).
-- source is a stable id (gmail thread, teams message, jira key) so a daily run can re-add safely.
create table if not exists ws_items (
  id               integer primary key,
  workspace        text not null,
  project          text,
  kind             text not null,
  person_key       text,
  title            text not null,
  detail           text,
  due              text,
  source           text,
  link             text,
  channel          text,
  draft            text,
  draft_to         text,
  draft_cc         text,
  draft_subject    text,
  gmail_draft_id   text,
  status           text not null default 'open',
  snooze_until     text,
  created_at       text not null,
  updated_at       text not null,
  done_at          text
);
create index if not exists ws_items_ws_idx on ws_items (workspace, status);
create unique index if not exists ws_items_source_idx on ws_items (workspace, source) where source is not null;
create table if not exists ws_docs (
  workspace        text not null,
  slug             text not null,
  project          text,
  title            text not null,
  body             text not null,
  updated_at       text not null,
  primary key (workspace, slug)
);
create table if not exists meetings (
  id               integer primary key,
  workspace        text not null,
  source           text not null,
  tool             text,
  title            text not null,
  held_at          text,
  project          text,
  attendees        text,
  summary          text,
  link             text,
  created_at       text not null,
  updated_at       text not null
);
create unique index if not exists meetings_source_idx on meetings (workspace, source);
create table if not exists meeting_actions (
  id               integer primary key,
  meeting_id       integer not null references meetings(id) on delete cascade,
  workspace        text not null,
  owner            text,
  mine             integer not null default 0,
  text             text not null,
  due              text,
  status           text not null default 'open',
  note             text,
  created_at       text not null,
  done_at          text
);
create unique index if not exists meeting_actions_text_idx on meeting_actions (meeting_id, text);
create index if not exists meeting_actions_ws_idx on meeting_actions (workspace, status);
`;

let db: DatabaseSync | null = null;

// A deliberate replacement: RESEED names the seed's id, and the volume holds a different one.
function reseedWanted() {
  const wanted = process.env.RESEED;
  const idFile = join(process.cwd(), "seed", "SEED_ID");
  if (!wanted || !existsSync(idFile) || readFileSync(idFile, "utf8").trim() !== wanted || !existsSync(DB_PATH)) return false;
  const probe = new DatabaseSync(DB_PATH);
  try {
    return (probe.prepare("select value from app_state where key = 'seed_id'").get() as { value: string } | undefined)?.value !== wanted;
  } catch {
    return true;
  } finally {
    probe.close();
  }
}

// The volume holds no people yet (missing file, or a blank one made before the seed arrived).
function emptyOrMissing() {
  if (!existsSync(DB_PATH)) return true;
  const probe = new DatabaseSync(DB_PATH);
  try {
    const n = (probe.prepare("select count(*) n from people").get() as { n: number }).n;
    return n === 0;
  } catch {
    return true;
  } finally {
    probe.close();
  }
}

export function getDb(): DatabaseSync {
  if (db) return db;
  mkdirSync(DATA_DIR, { recursive: true });
  if (process.env.DATA_DIR && existsSync(SEED_DB) && (emptyOrMissing() || reseedWanted())) {
    // Keep what was there before replacing it.
    if (existsSync(DB_PATH)) {
      mkdirSync(BACKUP_DIR, { recursive: true });
      const probe = new DatabaseSync(DB_PATH);
      probe.exec(`vacuum into '${join(BACKUP_DIR, `pre-reseed-${Date.now()}.db`)}'`);
      probe.close();
    }
    for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) rmSync(f, { force: true });
    writeFileSync(DB_PATH, gunzipSync(readFileSync(SEED_DB)));
  }
  const fresh = !existsSync(DB_PATH);
  db = new DatabaseSync(DB_PATH);
  db.exec("pragma journal_mode = wal; pragma synchronous = full; pragma foreign_keys = on; pragma busy_timeout = 5000;");
  if (fresh) db.exec(SCHEMA);
  db.exec(MIGRATIONS);
  addColumns(db, "ws_people", { data: "text" });
  addColumns(db, "people", { photo_url: "text", photo_checked_at: "text" });
  addColumns(db, "ready_state", { note: "text", needs_you: "integer", note_at: "text", note_by: "text", hold_reason: "text", cc_extra: "text", send_at: "text", send_by: "text", send_basis: "text", force: "integer" });
  dailyBackup(db);
  return db;
}

// Columns added to an existing table after it shipped (SQLite has no "add column if not exists").
function addColumns(d: DatabaseSync, table: string, cols: Record<string, string>) {
  const have = new Set((d.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
  for (const [c, type] of Object.entries(cols)) if (!have.has(c)) d.exec(`alter table ${table} add column ${c} ${type}`);
}

function dailyBackup(d: DatabaseSync) {
  mkdirSync(BACKUP_DIR, { recursive: true });
  const name = `hub-${new Date().toISOString().slice(0, 10)}.db`;
  const path = join(BACKUP_DIR, name);
  if (existsSync(path)) return;
  try {
    d.exec(`vacuum into '${path}'`);
  } catch {
    if (existsSync(DB_PATH)) copyFileSync(DB_PATH, path);
  }
  const old = readdirSync(BACKUP_DIR).filter((f) => f.startsWith("hub-")).sort().slice(0, -KEEP_BACKUPS);
  for (const f of old) rmSync(join(BACKUP_DIR, f));
}

export function transaction<T>(d: DatabaseSync, fn: () => T): T {
  d.exec("begin immediate");
  try {
    const out = fn();
    d.exec("commit");
    return out;
  } catch (e) {
    d.exec("rollback");
    throw e;
  }
}

// node:sqlite rows are null-prototype objects; React server components need plain ones.
export const plain = <T>(rows: unknown[]): T[] => rows.map((r) => ({ ...(r as object) }) as T);
export const now = () => new Date().toISOString();
