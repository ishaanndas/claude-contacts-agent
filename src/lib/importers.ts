import type { DatabaseSync } from "node:sqlite";
import { unzipSync, strFromU8 } from "fflate";
import { transaction } from "./db.ts";
import { parseCsv } from "./csv.ts";
import { addMembership, addTouch, classifyWho, liSlug, upsertPerson } from "./people.ts";

// File importers shared by the local script and the Connections page drop zone.
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const eventStmt = (db: DatabaseSync) =>
  db.prepare(`insert into events (id, name, date) values (?, ?, ?) on conflict (id) do update set name = excluded.name, date = coalesce(excluded.date, date)`);
const recountEvents = (db: DatabaseSync) => db.exec("update events set guests = (select count(*) from memberships m where m.kind = 'event' and m.ref_id = events.id)");

export function importLinkedInConnections(db: DatabaseSync, csv: string) {
  const conns = parseCsv(csv.includes("First Name,") ? csv.slice(csv.indexOf("First Name,")) : csv);
  transaction(db, () => {
    for (const c of conns) {
      const id = upsertPerson(db, { linkedin: c.URL, email: c["Email Address"], first_name: c["First Name"], last_name: c["Last Name"], company: c.Company, title: c.Position });
      if (id != null) addMembership(db, id, "connection", "linkedin", "Connected", c["Connected On"] ? new Date(c["Connected On"] + " UTC").toISOString().slice(0, 10) : null);
    }
  });
  return `${conns.length} LinkedIn connections`;
}

export function importLinkedInMessages(db: DatabaseSync, csv: string) {
  const msgs = parseCsv(csv);
  let n = 0;
  transaction(db, () => {
    for (const m of msgs) {
      if (m["IS MESSAGE DRAFT"] === "Yes") continue;
      const fromMe = liSlug(m["SENDER PROFILE URL"]) == null; // liSlug drops Ishaan's own profile
      const other = fromMe ? (m["RECIPIENT PROFILE URLS"] || "").split(",").map(liSlug).find(Boolean) : liSlug(m["SENDER PROFILE URL"]);
      if (!other || !m.DATE) continue;
      const id = upsertPerson(db, { linkedin: `https://www.linkedin.com/in/${other}`, full_name: fromMe ? m.TO : m.FROM });
      if (id == null) continue;
      const at = new Date(m.DATE.replace(" UTC", "Z").replace(" ", "T")).toISOString();
      if (addTouch(db, id, { at, channel: "linkedin", dir: fromMe ? "out" : "in", subject: m.SUBJECT || null, body: m.CONTENT?.slice(0, 4000), ref: `li:${m["CONVERSATION ID"]}:${m.DATE}:${fromMe ? "o" : "i"}` })) n++;
    }
  });
  return `${n} new LinkedIn messages`;
}

export function importLinkedInZip(db: DatabaseSync, buf: Uint8Array) {
  const files = unzipSync(buf, { filter: (f) => /(^|\/)(Connections|messages)\.csv$/i.test(f.name) });
  const out: string[] = [];
  for (const [name, data] of Object.entries(files)) {
    if (/connections\.csv$/i.test(name)) out.push(importLinkedInConnections(db, strFromU8(data)));
    if (/messages\.csv$/i.test(name)) out.push(importLinkedInMessages(db, strFromU8(data)));
  }
  if (!out.length) throw new Error("No Connections.csv or messages.csv in that zip");
  return out.join(", ");
}

export function importLumaEnriched(db: DatabaseSync, rows: any[]) {
  const ev = eventStmt(db);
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
  recountEvents(db);
  return `${rows.length} enriched Luma members`;
}

export function importLumaMembers(db: DatabaseSync, csv: string) {
  const rows = parseCsv(csv);
  transaction(db, () => {
    for (const r of rows) {
      const id = upsertPerson(db, { email: r.email, ids: [{ kind: "luma", value: r.user_id }], full_name: r.name, first_name: r.first_name, last_name: r.last_name });
      if (id != null)
        addMembership(db, id, "luma", "members", r.subscription_status, r.first_seen?.slice(0, 10), { approved: Number(r.event_approved_count || 0), checked_in: Number(r.event_checked_in_count || 0) });
    }
  });
  return `${rows.length} Luma members`;
}

// Event name comes from Luma's export file name: "<Event> - Guests - <date>.csv".
export const lumaEventName = (file: string) => file.split(" - Guests - ")[0].replace(/_ /g, ": ").replace(/ \(See Official Signup Link\)/, "").trim();

export function importLumaGuests(db: DatabaseSync, eventName: string, csv: string) {
  const rows = parseCsv(csv);
  const eid = `luma-${slugify(eventName)}`;
  eventStmt(db).run(eid, eventName, null);
  transaction(db, () => {
    for (const r of rows) {
      const li = Object.entries(r).find(([k, v]) => /linkedin/i.test(k) && /linkedin\.com|\/in\//i.test(v))?.[1];
      const about = Object.entries(r).filter(([k]) => /building|describes|working on|about yourself/i.test(k)).map(([, v]) => v);
      const id = upsertPerson(db, { email: r.email, linkedin: li, full_name: r.name, first_name: r.first_name, last_name: r.last_name, who: classifyWho(...about) });
      if (id != null) addMembership(db, id, "event", eid, r.checked_in_at ? "checked_in" : r.approval_status, r.created_at?.slice(0, 10));
    }
  });
  recountEvents(db);
  return `${rows.length} guests for ${eventName}`;
}

// Works out what a dropped file is from its name and header row.
export function importFile(db: DatabaseSync, name: string, buf: Uint8Array) {
  if (/\.zip$/i.test(name)) return importLinkedInZip(db, buf);
  const text = strFromU8(buf).replace(/^﻿/, "");
  if (/\.json$/i.test(name)) return importLumaEnriched(db, JSON.parse(text));
  const head = text.slice(0, 3000);
  if (/CONVERSATION ID/.test(head)) return importLinkedInMessages(db, text);
  if (/First Name,Last Name,URL/.test(head)) return importLinkedInConnections(db, text);
  if (/subscription_status/.test(head) && /user_id/.test(head)) return importLumaMembers(db, text);
  if (/guest_id|approval_status/.test(head)) return importLumaGuests(db, lumaEventName(name), text);
  throw new Error(`Not a LinkedIn export or Luma CSV: ${name}`);
}
