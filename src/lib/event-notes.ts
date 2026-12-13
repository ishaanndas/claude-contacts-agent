import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.ts";
import { addTouch, isOwnEmail } from "./people.ts";
import { lint } from "./ready-lint.ts";
import { bodyHtml } from "./ready.ts";
import { sendGmailNew } from "./gmail.ts";
import { OWNER_CC, SAM_MAILBOX, RESTAURANT_CAMPAIGNS, RESTAURANT_CC } from "./followup-config.ts";
import { importEventGuests } from "./importers.ts";

// Personal notes to the guests of one event (Dec 4: Ishaan asked for a hyper-tailored note to every senior
// guest of the Dec 14 evening, reviewed in Ready to send under an Event filter, nothing sent until he says).
// How each note goes (Ishaan, Dec 4: "send the Instantly ones in thread", "email from me for the Sam ones but in
// thread", "I should be cc'd"):
//   instantly  they replied to one of Ishaan's cold mailboxes: an Instantly reply in that thread, CC ishaan@techbrig.co
//              (and my restaurant partner on restaurant threads).
//   gmail-re   they replied in one of Sam's threads: a Gmail email from ishaan@techbrig.co with In-Reply-To set to
//              their message, so it lands in the same conversation on their side, signed by Ishaan.
//   gmail-new  no thread they wrote in: a new email from ishaan@techbrig.co.
// Never a reply to one of our own messages (that once sent 58 emails to our own inboxes).
// Kept apart from ready_state: a guest note never replaces someone's follow-up draft.

export const NOTE_MAILBOX = "ishaan@techbrig.co";
export type NoteGroup = "guest" | "interested" | "talked";
export const GROUP_LABEL: Record<NoteGroup, string> = {
  guest: "Signed up",
  interested: "Said yes, not on the list yet",
  talked: "Already talked",
};

export type NoteVia = "instantly" | "gmail-re" | "gmail-new";
export const VIA_LABEL: Record<NoteVia, string> = {
  instantly: "Instantly reply in their thread",
  "gmail-re": "From ishaan@techbrig.co, in their thread with Sam",
  "gmail-new": "New email from ishaan@techbrig.co",
};

export type EventNote = {
  id: number; // person id
  event_id: string;
  name: string;
  first: string | null;
  company: string | null;
  title: string | null;
  status: string | null;
  email: string | null;
  grp: NoteGroup;
  subject: string;
  draft: string;
  angle: string | null;
  meet: string | null;
  context: string | null;
  checked: boolean;
  state: "draft" | "sent";
  sent_at: string | null;
  sent_detail: string | null;
  draft_by: string | null;
  flags: string[];
  other_draft: boolean; // they also have a follow-up draft waiting in the main queue
  via: NoteVia;
  from: string; // the mailbox it goes from
  to: string | null;
  cc: string[];
  send_subject: string; // what the email's subject will be ("Re: ..." when in a thread)
  reply_to: string | null; // Instantly email id of THEIR message (instantly)
  in_reply_to: string | null; // Message-ID of their message (gmail-re)
};

// Their latest real email in an Instantly thread, if any, and how the note should go.
function routeFor(db: DatabaseSync, personId: number, email: string | null) {
  const rows = db
    .prepare("select ref, subject, data from touches where person_id = ? and dir = 'in' and ref like 'instantly:%' order by at desc limit 20")
    .all(personId) as { ref: string; subject: string | null; data: string | null }[];
  for (const r of rows) {
    let d: any = {};
    try { d = JSON.parse(r.data || "{}"); } catch {}
    if (d.auto || !d.mailbox || !d.from || isOwnEmail(d.from)) continue;
    // Only a reply from the guest themself (not an assistant, a team inbox or another address on file for someone else).
    if (!(db.prepare("select 1 from identities where person_id = ? and kind = 'email' and lower(value) = ?").get(personId, String(d.from).toLowerCase()) || (email && String(d.from).toLowerCase() === email.toLowerCase()))) continue;
    const box = String(d.mailbox);
    const boxName = (db.prepare("select name from mailboxes where email = ?").get(box) as { name: string | null } | undefined)?.name ?? "";
    const sam = SAM_MAILBOX.test(box) || /^sam/i.test(boxName);
    const camp = d.campaign ? ((db.prepare("select name from campaigns where id = ?").get(d.campaign) as { name: string } | undefined)?.name ?? "") : "";
    const restaurant = RESTAURANT_CAMPAIGNS.some((x) => x.test(camp));
    // Always "Re: " exactly: Instantly's reply API rejected "RE: ..." (Oct 12 lesson).
    const subj = r.subject ? `Re: ${r.subject.trim().replace(/^(re|fwd?):\s*/gi, "").replace(/^(re|fwd?):\s*/gi, "")}` : null;
    if (sam) {
      if (!d.mid) continue;
      return { via: "gmail-re" as const, from: NOTE_MAILBOX, to: String(d.from), cc: restaurant ? [...RESTAURANT_CC] : [], subject: subj, reply_to: null, in_reply_to: String(d.mid) };
    }
    return { via: "instantly" as const, from: box, to: String(d.from), cc: [...OWNER_CC, ...(restaurant ? RESTAURANT_CC : [])], subject: subj, reply_to: r.ref.slice("instantly:".length), in_reply_to: null };
  }
  return { via: "gmail-new" as const, from: NOTE_MAILBOX, to: email, cc: [] as string[], subject: null as string | null, reply_to: null, in_reply_to: null };
}

export function noteEvents(db: DatabaseSync) {
  return db
    .prepare(
      `select n.event_id as id, coalesce(e.name, n.event_id) as name, e.date as date, count(*) as n,
              sum(n.status = 'draft') as drafts, sum(n.status = 'sent') as sent
         from event_notes n left join events e on e.id = n.event_id
        group by n.event_id order by e.date desc`,
    )
    .all()
    // Plain objects: node:sqlite rows have a null prototype, which the page cannot hand to client components.
    .map((r: any) => ({ id: String(r.id), name: String(r.name), date: r.date ?? null, n: Number(r.n), drafts: Number(r.drafts ?? 0), sent: Number(r.sent ?? 0) }));
}

const flagsFor = (draft: string, email: string | null, status: string | null) => {
  const f = lint(draft, "Ishaan");
  if (!email) f.push("No email address");
  else if (isOwnEmail(email)) f.push("Would go to one of our own addresses");
  if (status && ["unsubscribed", "bounced", "pass"].includes(status)) f.push(`Status is ${status}`);
  return f;
};

export function listNotes(db: DatabaseSync, eventId: string): EventNote[] {
  const rows = db
    .prepare(
      `select n.*, p.full_name, p.first_name, p.company, p.title, p.status as person_status,
              (select 1 from ready_state r where r.person_id = n.person_id and r.draft is not null) as other_draft
         from event_notes n join people p on p.id = n.person_id
        where n.event_id = ?
        order by n.status = 'sent', p.full_name`,
    )
    .all(eventId) as Record<string, any>[];
  return rows.map((r) => {
    const draft = String(r.draft ?? "");
    const route = routeFor(db, r.person_id, r.email);
    const flags = r.status === "sent" ? [] : flagsFor(draft, route.to, r.person_status);
    if (r.status !== "sent" && route.via !== "gmail-new" && route.to && r.email && route.to.toLowerCase() !== String(r.email).toLowerCase()) {
      const known = db.prepare("select 1 from identities where person_id = ? and kind = 'email' and lower(value) = ?").get(r.person_id, route.to.toLowerCase());
      if (!known) flags.push(`Their thread reply came from ${route.to}, not ${r.email}`);
    }
    return {
      id: r.person_id,
      event_id: r.event_id,
      name: String(r.full_name || r.email || r.person_id).replace(/^[^\p{L}]+/u, ""),
      first: r.first_name,
      company: r.company,
      title: r.title,
      status: r.person_status,
      email: r.email,
      grp: (r.grp as NoteGroup) || "guest",
      subject: r.subject || "",
      draft,
      angle: r.angle,
      meet: r.meet,
      context: r.context,
      checked: Boolean(r.checked) && !flags.length,
      state: r.status === "sent" ? "sent" : "draft",
      sent_at: r.sent_at,
      sent_detail: r.sent_detail,
      draft_by: r.draft_by,
      flags,
      other_draft: Boolean(r.other_draft),
      via: route.via,
      from: route.from,
      to: route.to,
      cc: route.cc,
      send_subject: route.subject || r.subject || "",
      reply_to: route.reply_to,
      in_reply_to: route.in_reply_to,
    } as EventNote;
  });
}

// Add or replace drafts. Finds each person by email; anyone not in the hub yet is added as a guest of the event.
export function loadNotes(
  db: DatabaseSync,
  event: { id: string; name: string; date?: string | null },
  notes: { email: string; name: string; grp: NoteGroup; subject: string; draft: string; angle?: string | null; meet?: string | null; context?: string | null; check?: boolean }[],
  by = "Claude",
) {
  const find = db.prepare("select p.id from identities i join people p on p.id = i.person_id where i.kind = 'email' and lower(i.value) = ? limit 1");
  const out = { added: 0, updated: 0, created_people: 0, kept_sent: 0, missing: [] as string[] };
  for (const n of notes) {
    const email = n.email.trim().toLowerCase();
    let row = find.get(email) as { id: number } | undefined;
    if (!row) {
      importEventGuests(db, { name: event.name, date: event.date ?? null }, [{ name: n.name, email }]);
      row = find.get(email) as { id: number } | undefined;
      if (row) out.created_people++;
    }
    if (!row) { out.missing.push(email); continue; }
    const prev = db.prepare("select status from event_notes where person_id = ? and event_id = ?").get(row.id, event.id) as { status: string } | undefined;
    if (prev?.status === "sent") { out.kept_sent++; continue; }
    db.prepare(
      `insert into event_notes (person_id, event_id, grp, email, subject, draft, angle, meet, context, checked, status, draft_by, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)
       on conflict (person_id, event_id) do update set grp = excluded.grp, email = excluded.email, subject = excluded.subject, draft = excluded.draft,
         angle = excluded.angle, meet = excluded.meet, context = excluded.context, checked = excluded.checked, draft_by = excluded.draft_by, updated_at = excluded.updated_at`,
    ).run(row.id, event.id, n.grp, email, n.subject.trim(), n.draft.replace(/\r/g, "").trim(), n.angle ?? null, n.meet ?? null, n.context ?? null, n.check ? 1 : 0, by, now());
    prev ? out.updated++ : out.added++;
  }
  return out;
}

export function saveNote(db: DatabaseSync, id: number, eventId: string, set: { draft?: string; subject?: string; checked?: boolean }, by = "Ishaan") {
  const cur = db.prepare("select status from event_notes where person_id = ? and event_id = ?").get(id, eventId) as { status: string } | undefined;
  if (!cur) throw new Error(`No note for ${id} at ${eventId}`);
  if (cur.status === "sent") throw new Error("Already sent");
  const cols: Record<string, string | number | null> = { updated_at: now() };
  if (set.draft != null) ((cols.draft = set.draft.replace(/\r/g, "").trim()), (cols.draft_by = by));
  if (set.subject != null) cols.subject = set.subject.trim();
  if (set.checked != null) cols.checked = set.checked ? 1 : 0;
  const keys = Object.keys(cols);
  db.prepare(`update event_notes set ${keys.map((k) => `${k} = ?`).join(", ")} where person_id = ? and event_id = ?`).run(...keys.map((k) => cols[k]), id, eventId);
  return listNotes(db, eventId).find((n) => n.id === id);
}

export function removeNote(db: DatabaseSync, id: number, eventId: string) {
  db.prepare("delete from event_notes where person_id = ? and event_id = ? and status != 'sent'").run(id, eventId);
}

// Sends the named notes (never "all"): a new email from Ishaan's Gmail to each guest.
// texts/subjects: what is on screen right now, so unsaved edits go out as shown.
export async function sendNotes(
  db: DatabaseSync,
  eventId: string,
  ids: number[],
  by = "Ishaan",
  edits: { texts?: Record<string, string>; subjects?: Record<string, string> } = {},
) {
  const notes = listNotes(db, eventId);
  const out: { id: number; name: string; status: "sent" | "blocked" | "failed"; detail: string }[] = [];
  for (const id of ids) {
    const n = notes.find((x) => x.id === id);
    if (!n) { out.push({ id, name: String(id), status: "blocked", detail: "No note for this person" }); continue; }
    if (n.state === "sent") { out.push({ id, name: n.name, status: "blocked", detail: `Already sent ${n.sent_at}` }); continue; }
    const text = (edits.texts?.[String(id)] ?? n.draft).replace(/\r/g, "").trim();
    // In a thread the subject is the thread's ("Re: ..."); only a new email uses the note's own subject.
    const subject = n.via === "gmail-new" ? (edits.subjects?.[String(id)] ?? n.subject).trim() : n.send_subject;
    const flags = [...flagsFor(text, n.to, n.status), ...n.flags.filter((f) => f.startsWith("Their thread reply came from"))];
    if (!subject) flags.push("No subject");
    if (flags.length) { out.push({ id, name: n.name, status: "blocked", detail: `Fix first: ${flags.join("; ")}` }); continue; }
    const via = n.via === "instantly" ? "instantly" : "gmail";
    const log = (status: string, extra: { error?: string | null; email_id?: string | null } = {}) =>
      db.prepare(
        `insert into ready_sends (person_id, at, lane, step, via, mailbox, subject, cc, to_addr, body, status, error, email_id, by) values (?, ?, ?, null, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, now(), `event-note:${eventId}`, via, n.from, subject, n.cc.join(",") || null, n.to, text, status, extra.error ?? null, extra.email_id ?? null, by);
    try {
      let detail: string;
      if (n.via === "instantly") {
        const { api } = await import("./instantly.ts");
        const j: any = await api("/emails/reply", {
          method: "POST",
          body: { reply_to_uuid: n.reply_to, eaccount: n.from, subject, ...(n.cc.length ? { cc_address_email_list: n.cc.join(",") } : {}), body: { text, html: bodyHtml(text) } },
        });
        const sentTo = String(j?.to_address_email_list ?? "").toLowerCase();
        const wrong = sentTo && (sentTo.split(/[,\s]+/).some((a: string) => a && isOwnEmail(a)) || !sentTo.includes(n.to!.toLowerCase()));
        log(wrong ? "sent-check" : "sent", { email_id: j?.id ?? null, error: wrong ? `Instantly says it went to ${sentTo}` : null });
        addTouch(db, id, { at: new Date().toISOString(), channel: "email", dir: "out", subject, body: text, ref: `instantly:${j?.id ?? `note-${id}-${Date.now()}`}`, data: { mailbox: n.from, kind: "manual", via: "event-note", event: eventId } });
        detail = wrong ? `CHECK: Instantly lists ${sentTo} as the recipient` : `Sent in thread from ${n.from} to ${n.to}${n.cc.length ? `, cc ${n.cc.join(", ")}` : ""}`;
      } else {
        const r = await sendGmailNew(db, { mailbox: NOTE_MAILBOX, to: n.to!, cc: n.cc, subject, text, html: bodyHtml(text), inReplyTo: n.in_reply_to });
        log("sent", { email_id: r.id });
        addTouch(db, id, { at: new Date().toISOString(), channel: "gmail", dir: "out", subject, body: text, ref: `gmail:${NOTE_MAILBOX}:${r.id}`, data: { mailbox: NOTE_MAILBOX, thread: r.threadId, from: NOTE_MAILBOX, via: "event-note", event: eventId } });
        detail = `Sent from ${NOTE_MAILBOX} to ${n.to}${n.in_reply_to ? " (in their thread with Sam)" : ""}${n.cc.length ? `, cc ${n.cc.join(", ")}` : ""}`;
      }
      db.prepare("update event_notes set status = 'sent', sent_at = ?, sent_detail = ?, draft = ?, subject = ?, checked = 0, updated_at = ? where person_id = ? and event_id = ?").run(now(), detail, text, subject, now(), id, eventId);
      out.push({ id, name: n.name, status: "sent", detail });
    } catch (e) {
      const msg = String(e instanceof Error ? e.message : e).slice(0, 300);
      log("failed", { error: msg });
      out.push({ id, name: n.name, status: "failed", detail: msg });
    }
  }
  return out;
}
