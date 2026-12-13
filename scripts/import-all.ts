// Loads every source into data/hub.db. Safe to re-run: people are matched by
// email, LinkedIn or source id, and only blanks are filled.
//   node scripts/import-all.ts [ledger|linkedin|luma|research|clients|instantly ...]
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { getDb, transaction } from "../src/lib/db.ts";
import { parseCsv } from "../src/lib/csv.ts";
import { addMembership, addTouch, autoStatus, classifyWho, dedupeByNameCompany, liSlug, normEmail, upsertPerson } from "../src/lib/people.ts";
import { api, loadOwnAddresses, syncInstantly, syncMailboxes } from "../src/lib/instantly.ts";

const SP = join(homedir(), "Documents/SP_Claude");
const DL = join(homedir(), "Downloads");
for (const line of readFileSync(join(SP, ".env"), "utf8").split("\n")) {
  const m = line.match(/^(INSTANTLY_API_KEY|APOLLO_API_KEY)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

const db = getDb();
const only = process.argv.slice(2);
const want = (s: string) => !only.length || only.includes(s);
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

// ---------- Mailboxes first: they decide which addresses are Ishaan's own.
if (want("mailboxes") || want("instantly")) {
  const camps: any[] = [];
  let after: string | undefined;
  do {
    const j = await api(`/campaigns?limit=100${after ? `&starting_after=${after}` : ""}`);
    camps.push(...j.items);
    after = j.next_starting_after;
  } while (after);
  console.log(`mailboxes: ${await syncMailboxes(db, camps)}`);
}
loadOwnAddresses(db);

// ---------- Network Ledger (LinkedIn connections + statuses + CRM lists)
if (want("ledger")) {
  const path = process.env.LEDGER_DB || join(SP, "network-ledger/data/ledger.db");
  const L = new DatabaseSync(path, { readOnly: true });
  const conns = L.prepare(
    `select c.*, m.status, m.note, m.status_at, m.website as meta_site from connections c
     left join connection_meta m on m.li_slug = c.li_slug`,
  ).all() as any[];
  const mapStatus: Record<string, string> = {
    queued: "new", messaged: "contacted", follow_up_1: "contacted", follow_up_2: "contacted", follow_up_3: "contacted",
    replied: "replied", meeting: "meeting", won: "client", pass: "pass",
  };
  transaction(db, () => {
    for (const c of conns) {
      const id = upsertPerson(db, {
        linkedin: `https://www.linkedin.com/in/${c.li_slug}`, email: c.email, full_name: c.full_name, first_name: c.first_name, last_name: c.last_name,
        company: c.company, title: c.position, website: c.meta_site,
      });
      if (id == null) continue;
      addMembership(db, id, "connection", "linkedin", "Connected", c.connected_on);
      if (c.note) db.prepare("update people set note = coalesce(note, ?) where id = ?").run(c.note, id);
      const s = mapStatus[c.status];
      if (s) autoStatus(db, id, s as any, c.status_at);
    }
    const lists = L.prepare("select * from lists").all() as any[];
    for (const l of lists) {
      if (/^test|delete me/i.test(l.name)) continue;
      const rows = L.prepare("select * from contacts where list_id = ? and deleted_at is null").all(l.id) as any[];
      for (const r of rows) {
        const id = upsertPerson(db, { email: r.email, linkedin: r.linkedin_url, full_name: r.name, company: r.company, title: r.title, location: r.location, website: r.website });
        if (id != null) addMembership(db, id, "list", `ledger:${l.name}`, r.status, r.status_at);
      }
    }
  });
  console.log(`ledger: ${conns.length} connections from ${path}`);
}

// ---------- Live Network Ledger export (statuses, notes and lists set by hand on Railway)
if (want("ledger-live")) {
  const f = readdirSync(DL).filter((x) => /^network-ledger-live-.*\.json$/.test(x)).sort().pop();
  if (f) {
    const j = JSON.parse(readFileSync(join(DL, f), "utf8"));
    const mapStatus: Record<string, string> = {
      queued: "new", messaged: "contacted", follow_up_1: "contacted", follow_up_2: "contacted", follow_up_3: "contacted",
      replied: "replied", meeting: "meeting", won: "client", pass: "pass",
    };
    let n = 0;
    transaction(db, () => {
      for (const m of j.meta) {
        const id = upsertPerson(db, { linkedin: `https://www.linkedin.com/in/${m.slug}`, website: m.website });
        if (id == null) continue;
        if (m.note) db.prepare("update people set note = coalesce(note, ?) where id = ?").run(m.note, id);
        const s = mapStatus[m.status];
        const at = m.statusAt || m.updatedAt;
        // A status Ishaan picked in the ledger is a human choice; keep it unless something newer exists.
        if (s) {
          const cur = db.prepare("select status_at from people where id = ?").get(id) as any;
          if (!cur.status_at || cur.status_at < at) (db.prepare("update people set status = ?, status_at = ?, status_source = 'manual' where id = ?").run(s, at, id), n++);
        }
        if (m.status !== "new") addMembership(db, id, "list", "ledger:LinkedIn outreach", m.status.replace(/_/g, " "), at);
      }
      for (const l of j.lists) {
        for (const c of l.contacts) {
          if (c.deletedAt) continue;
          const id = upsertPerson(db, { email: c.email, linkedin: c.linkedinUrl, full_name: c.name, company: c.company, title: c.title, location: c.location, website: c.website, ids: c.email || c.linkedinUrl ? [] : [{ kind: "ledger-contact", value: c.id }] });
          if (id == null) continue;
          addMembership(db, id, "list", `ledger:${l.name}`, c.status, c.statusAt);
          if (c.note) db.prepare("update people set note = coalesce(note, ?) where id = ?").run(c.note, id);
        }
      }
    });
    console.log(`ledger-live: ${j.meta.length} statuses (${n} applied), ${j.lists.length} lists from ${f}`);
  }
}

// ---------- LinkedIn data export (newer connections + messages)
if (want("linkedin")) {
  const zip = readdirSync(DL).filter((f) => /LinkedInDataExport.*\.zip/i.test(f)).sort().pop();
  if (zip) {
    const read = (name: string) => execFileSync("unzip", ["-p", join(DL, zip), name], { maxBuffer: 1 << 28 }).toString("utf8");
    const connText = read("Connections.csv");
    const conns = parseCsv(connText.slice(connText.indexOf("First Name,")));
    const msgs = parseCsv(read("messages.csv"));
    let n = 0;
    transaction(db, () => {
      for (const c of conns) {
        const id = upsertPerson(db, {
          linkedin: c.URL, email: c["Email Address"], first_name: c["First Name"], last_name: c["Last Name"],
          company: c.Company, title: c.Position,
        });
        if (id != null) addMembership(db, id, "connection", "linkedin", "Connected", c["Connected On"] ? new Date(c["Connected On"] + " UTC").toISOString().slice(0, 10) : null);
      }
      for (const m of msgs) {
        if (m["IS MESSAGE DRAFT"] === "Yes") continue;
        const fromMe = liSlug(m["SENDER PROFILE URL"]) == null; // liSlug drops Ishaan's own profile
        const other = fromMe ? (m["RECIPIENT PROFILE URLS"] || "").split(",").map(liSlug).find(Boolean) : liSlug(m["SENDER PROFILE URL"]);
        if (!other) continue;
        const id = upsertPerson(db, { linkedin: other, full_name: fromMe ? m.TO : m.FROM });
        if (id == null) continue;
        const at = new Date(m.DATE.replace(" UTC", "Z").replace(" ", "T")).toISOString();
        if (addTouch(db, id, { at, channel: "linkedin", dir: fromMe ? "out" : "in", subject: m.SUBJECT || null, body: m.CONTENT?.slice(0, 4000), ref: `li:${m["CONVERSATION ID"]}:${m.DATE}:${fromMe ? "o" : "i"}` })) n++;
      }
    });
    console.log(`linkedin: ${conns.length} connections, ${n} messages from ${zip}`);
  }
}

// ---------- Luma (enriched member file, latest members export, per-event guest lists)
if (want("luma")) {
  const ev = db.prepare(`insert into events (id, name, date) values (?, ?, ?) on conflict (id) do update set name = excluded.name, date = coalesce(excluded.date, date)`);
  const enriched = join(DL, "Luma Enrichment/merged.json");
  if (existsSync(enriched)) {
    const rows = JSON.parse(readFileSync(enriched, "utf8")) as any[];
    transaction(db, () => {
      for (const r of rows) {
        const id = upsertPerson(db, {
          email: r.email, linkedin: r.linkedin, full_name: r.name, first_name: r.first_name, last_name: r.last_name,
          company: r.organization, title: r.role_self_reported, location: [r.city, r.country].filter(Boolean).join(", "), website: r.website,
          who: classifyWho(r.role_self_reported, r.working_on, r.org_type === "VC / Investor" ? "investor" : "", r.org_type === "University" ? "student" : "", r.role_hint),
        });
        if (id == null) continue;
        for (const e of String(r.events_list || "").split(" ; ")) {
          const m = e.trim().match(/^(\d{4}-\d{2}-\d{2}) (.*?)(?: \[([\w,]+)\])?$/);
          if (!m) continue;
          const eid = `${m[1]}-${slugify(m[2])}`;
          ev.run(eid, m[2].trim(), m[1]);
          const st = m[3] || "approved";
          addMembership(db, id, "event", eid, /checkedin/.test(st) ? "checked_in" : st.split(",")[0], m[1]);
        }
        if (r.working_on || r.looking_for)
          db.prepare("update people set extra = coalesce(extra, ?) where id = ?").run(JSON.stringify({ working_on: r.working_on || null, looking_for: r.looking_for || null }), id);
      }
    });
    console.log(`luma: ${rows.length} enriched members`);
  }

  const members = readdirSync(DL).filter((f) => /^Ishaan's events - Members - .*\.csv$/.test(f)).sort().pop();
  if (members) {
    const rows = parseCsv(readFileSync(join(DL, members), "utf8"));
    transaction(db, () => {
      for (const r of rows) {
        const id = upsertPerson(db, { email: r.email, ids: [{ kind: "luma", value: r.user_id }], full_name: r.name, first_name: r.first_name, last_name: r.last_name });
        if (id != null)
          addMembership(db, id, "luma", "members", r.subscription_status, r.first_seen?.slice(0, 10), {
            approved: Number(r.event_approved_count || 0), checked_in: Number(r.event_checked_in_count || 0),
          });
      }
    });
    console.log(`luma: ${rows.length} members from ${members}`);
  }

  // Newest export per event wins; the "approved" exports are subsets of the full ones.
  const guestFiles = readdirSync(DL).filter((f) => / - Guests - .*\.csv$/.test(f));
  const byEvent = new Map<string, string>();
  for (const f of guestFiles) {
    const name = f.split(" - Guests - ")[0].replace(/_ /g, ": ").replace(/ \(See Official Signup Link\)/, "");
    const prev = byEvent.get(name);
    const full = !/ - approved - /.test(f);
    if (!prev || (full && / - approved - /.test(prev)) || (full === !/ - approved - /.test(prev) && statSync(join(DL, f)).mtimeMs > statSync(join(DL, prev)).mtimeMs)) byEvent.set(name, f);
  }
  for (const [name, f] of byEvent) {
    const rows = parseCsv(readFileSync(join(DL, f), "utf8"));
    const eid = `luma-${slugify(name)}`;
    ev.run(eid, name, null);
    transaction(db, () => {
      for (const r of rows) {
        const li = Object.entries(r).find(([k, v]) => /linkedin/i.test(k) && /linkedin\.com|\/in\//i.test(v))?.[1];
        const about = Object.entries(r).filter(([k]) => /building|describes|working on|about yourself/i.test(k)).map(([, v]) => v);
        const id = upsertPerson(db, { email: r.email, linkedin: li, full_name: r.name, first_name: r.first_name, last_name: r.last_name, who: classifyWho(...about) });
        if (id != null) addMembership(db, id, "event", eid, r.checked_in_at ? "checked_in" : r.approval_status, r.created_at?.slice(0, 10));
      }
    });
    console.log(`luma: ${rows.length} guests for ${name}`);
  }
  db.exec("update events set guests = (select count(*) from memberships m where m.kind = 'event' and m.ref_id = events.id)");
}

// ---------- Research files: attach LinkedIn URLs and titles to people we already have
if (want("research")) {
  let n = 0;
  const attach = (email?: string, li?: string, title?: string, company?: string) => {
    const e = normEmail(email);
    if (!e || !liSlug(li)) return;
    const r = db.prepare("select person_id from identities where kind = 'email' and value = ?").get(e) as any;
    if (r) (upsertPerson(db, { email: e, linkedin: li, title, company }), n++);
  };
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)]));
  transaction(db, () => {
    for (const f of walk(join(SP, "drafts"))) {
      try {
        if (f.endsWith(".csv")) {
          for (const r of parseCsv(readFileSync(f, "utf8"))) {
            const get = (re: RegExp) => Object.entries(r).find(([k]) => re.test(k))?.[1];
            attach(get(/^(email|work_email|email_address)$/i), get(/linkedin/i), get(/^(title|job_title|position)$/i), get(/^(company|company_name|organization)$/i));
          }
        } else if (f.endsWith(".json") && statSync(f).size < 50e6) {
          const j = JSON.parse(readFileSync(f, "utf8"));
          for (const r of Array.isArray(j) ? j : Object.values(j)) if (r && typeof r === "object") attach((r as any).email, (r as any).linkedin_url || (r as any).linkedin || (r as any).li, (r as any).title, (r as any).org || (r as any).company);
        }
      } catch {}
    }
  });
  console.log(`research: ${n} LinkedIn links attached (${basename(SP)}/drafts)`);
}

// ---------- Clients (seed only; edit in the app)
if (want("clients")) {
  const seed = JSON.parse(readFileSync(join(process.cwd(), "scripts/clients.json"), "utf8")) as { name: string; website?: string; note?: string; contacts?: { name: string; email?: string; linkedin?: string; role?: string }[] }[];
  transaction(db, () => {
    for (const c of seed) {
      db.prepare("insert into clients (name, website, note) values (?, ?, ?) on conflict (name) do nothing").run(c.name, c.website ?? null, c.note ?? null);
      const { id } = db.prepare("select id from clients where name = ?").get(c.name) as any;
      for (const p of c.contacts || []) {
        const pid = upsertPerson(db, { email: p.email, linkedin: p.linkedin, full_name: p.name, company: c.name, ids: p.email || p.linkedin ? [] : [{ kind: "client-contact", value: `${c.name}:${p.name}` }] });
        if (pid != null) db.prepare("update people set client_id = coalesce(client_id, ?), client_role = coalesce(client_role, ?) where id = ?").run(id, p.role ?? null, pid);
      }
    }
  });
  console.log(`clients: ${seed.length}`);
}

if (want("instantly")) {
  const r = await syncInstantly(db, (s) => console.log("  " + s));
  console.log(`instantly: ${r.campaigns} campaigns, ${r.leads} leads, ${r.replies} new replies, ${r.statusChanges} status changes in ${Math.round(r.ms / 1000)}s`);
}

if (want("dedupe") || !only.length || want("instantly")) console.log(`dedupe: ${transaction(db, () => dedupeByNameCompany(db))} merged (same name and company)`);

const c = db.prepare("select count(*) n from people").get() as any;
console.log(`people: ${c.n}`);
