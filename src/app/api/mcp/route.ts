import { digestBody, sendDigest } from "@/lib/digest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { importEventGuests } from "@/lib/importers";
import { listNotes, loadNotes, noteEvents, saveNote, sendNotes } from "@/lib/event-notes";
import { autoInvite } from "@/lib/auto-invite";
import { eventReplies } from "@/lib/event-replies";
import { inviteReminders } from "@/lib/invite-reminders";
import { setStatus } from "@/lib/people";
import { STATUSES, campaignUrl, liUrl, type Status } from "@/lib/constants";
import { campaigns, clientsWithPeople, eventPeople, eventsList, followUps, listPeople, personDetail, VIEWS, type View } from "@/lib/queries";
import { newPart } from "@/lib/text";
import { loadSharedEnv } from "@/lib/env";
import { syncInstantly } from "@/lib/instantly";
import { syncGmail } from "@/lib/gmail";
import { enrichResults, findSimilar, peopleSearch, saveSearch } from "@/lib/apollo";
import { setTag, TAGS, tagCounts } from "@/lib/tags";
import { liSlug } from "@/lib/people";
import { importWorkspace, isWorkspace, KINDS, PROJECTS, removeWsPerson, setItemStatus, setWsDoc, touchWsPerson, upsertWsItem, upsertWsPerson, wsDocs, wsPeople, wsToday } from "@/lib/workspace";
import { actionCounts, actionList, isActionWorkspace, meetingSources, setActionStatus, upsertMeeting } from "@/lib/meetings";
import { buildQueue, markPrepared, readySummary, saveDraft, scheduleSend, scheduledSends, sendReady, setChecked, setNote, skip, snooze, unhold, type ReadyItem } from "@/lib/ready";

export const maxDuration = 800;

// Claude Code, Claude on the phone, or any MCP client talks to the app here.
// Auth: MCP_TOKEN as a Bearer header or ?key= (connectors that only take a URL).
function allowed(req: Request) {
  const token = process.env.MCP_TOKEN;
  if (!token) return process.env.NODE_ENV !== "production";
  const url = new URL(req.url);
  return req.headers.get("authorization") === `Bearer ${token}` || url.searchParams.get("key") === token;
}

const APP = () => process.env.APP_URL || "http://localhost:4966";
const text = (v: unknown) => ({ content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 1) }] });
const statusIds = STATUSES.map((s) => s.id) as [Status, ...Status[]];

function resolveIds(ids?: number[], emails?: string[]) {
  const db = getDb();
  const out = new Set(ids ?? []);
  for (const e of emails ?? []) {
    const r = db.prepare("select person_id from identities where kind = 'email' and value = ?").get(e.trim().toLowerCase()) as { person_id: number } | undefined;
    if (r) out.add(r.person_id);
  }
  return [...out];
}

function server() {
  const s = new McpServer({ name: "techbrig-contacts", version: "1.0.0" });

  s.tool(
    "search_people",
    "Find people in Ishaan's contacts. Views: waiting (they wrote last, last 60 days), replied, campaigns, connections (LinkedIn), starred, all.",
    { query: z.string().optional(), view: z.enum(VIEWS.map((v) => v.id) as [View, ...View[]]).optional(), status: z.enum(statusIds).optional(), campaign_id: z.string().optional(), who: z.string().optional(), tag: z.string().optional().describe(`Industry tag: ${TAGS.map((t) => t.id).join(", ")} or any custom tag`), limit: z.number().max(200).optional() },
    async (a) => {
      const { rows, total } = listPeople(a.view ?? "all", { q: a.query, status: a.status, campaign: a.campaign_id, who: a.who, tag: a.tag, limit: a.limit ?? 25 });
      return text({
        total,
        people: rows.map((r) => ({ id: r.id, name: r.full_name, title: r.title, company: r.company, email: r.email, linkedin: liUrl(r.linkedin), status: r.status, who: r.who, tags: r.tags?.split(",") ?? [], last_in: r.last_in_at, last_out: r.last_out_at, campaigns: r.campaigns?.split(";;").map((c) => c.split("|").slice(0, 2).join(" · ")) })),
      });
    },
  );

  s.tool(
    "follow_ups",
    "Who to get back to. waiting = they wrote last (you owe a reply, last 120 days); nudge = you wrote last and they have not answered since (last 90 days, people who have really replied before). Returns counts and the people in the chosen list.",
    { show: z.enum(["waiting", "nudge"]).optional(), query: z.string().optional(), tag: z.string().optional(), limit: z.number().max(200).optional() },
    async (a) => {
      const f = followUps({ q: a.query, tag: a.tag });
      const rows = a.show === "nudge" ? f.nudge : f.waiting;
      return text({
        counts: { waiting: f.waiting.length, nudge: f.nudge.length, upcoming_calls: f.upcoming.length, later: f.later.length },
        show: a.show ?? "waiting",
        people: rows.slice(0, a.limit ?? 50).map((r) => ({ id: r.id, name: r.full_name, company: r.company, email: r.email, status: r.status, last_in: r.last_in_at, last_out: r.last_out_at, said: newPart(r.last_said).slice(0, 200) })),
      });
    },
  );

  s.tool("get_person", "Everything about one person: details, campaigns, events and the message timeline.", { id: z.number() }, async ({ id }) => {
    const d = personDetail(id);
    if (!d) return text("Not found");
    return text({ ...d, app_link: `${APP()}/?view=all&q=${encodeURIComponent(d.person.full_name)}` });
  });

  s.tool(
    "update_status",
    `Set the status for people by id or email. Statuses: ${STATUSES.map((x) => `${x.id} (${x.label})`).join(", ")}.`,
    { ids: z.array(z.number()).optional(), emails: z.array(z.string()).optional(), status: z.enum(statusIds) },
    async (a) => {
      const ids = resolveIds(a.ids, a.emails);
      setStatus(getDb(), ids, a.status);
      return text(`Set ${ids.length} people to ${a.status}`);
    },
  );

  s.tool("add_note", "Replace the note on a person.", { id: z.number(), note: z.string() }, async ({ id, note }) => {
    getDb().prepare("update people set note = ? where id = ?").run(note, id);
    return text("Saved");
  });

  s.tool("star", "Star or unstar people.", { ids: z.array(z.number()), starred: z.boolean() }, async ({ ids, starred }) => {
    const st = getDb().prepare("update people set starred = ? where id = ?");
    for (const id of ids) st.run(starred ? 1 : 0, id);
    return text(`Updated ${ids.length}`);
  });

  s.tool(
    "tag_people",
    "Add or remove an industry tag on people, by id or email. Manual tags stick; auto tags are rebuilt from company, title and campaigns on every sync.",
    { ids: z.array(z.number()).optional(), emails: z.array(z.string()).optional(), tag: z.string(), on: z.boolean().optional() },
    async ({ ids = [], emails = [], tag, on }) => {
      const db = getDb();
      const look = db.prepare("select person_id from identities where kind = 'email' and value = ?");
      const missing: string[] = [];
      for (const e of emails) {
        const r = look.get(e.trim().toLowerCase()) as { person_id: number } | undefined;
        if (r) ids.push(r.person_id);
        else missing.push(e);
      }
      const n = setTag(db, [...new Set(ids)], tag.trim().toLowerCase().replace(/\s+/g, "-"), on !== false);
      return text({ tagged: n, missing, counts: tagCounts(db) });
    },
  );

  s.tool(
    "add_email",
    "Link another email address to a person (e.g. a personal address they wrote from). Ready replies to that address stop being flagged as going to someone else. Refuses an address that already belongs to someone else, unless that other record is an empty duplicate (no messages), in which case the address moves over.",
    { id: z.number(), email: z.string() },
    async ({ id, email }) => {
      const db = getDb();
      const e = email.trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return text({ ok: false, error: "Not an email address" });
      const owner = db.prepare("select person_id from identities where kind = 'email' and value = ?").get(e) as { person_id: number } | undefined;
      if (owner && owner.person_id !== id) {
        const used = db.prepare("select count(*) n from touches where person_id = ?").get(owner.person_id) as { n: number };
        if (used.n) return text({ ok: false, error: `Already belongs to person ${owner.person_id}, who has ${used.n} messages` });
        db.prepare("update identities set person_id = ? where kind = 'email' and value = ?").run(id, e);
        return text({ ok: true, id, email: e, moved_from: owner.person_id });
      }
      db.prepare("insert or ignore into identities (kind, value, person_id) values ('email', ?, ?)").run(e, id);
      return text({ ok: true, id, email: e });
    },
  );

  s.tool(
    "set_linkedin",
    "Fill in LinkedIn profiles by email for people who have none yet. Never overwrites an existing profile and skips a profile that already belongs to someone else.",
    { rows: z.array(z.object({ email: z.string(), linkedin: z.string() })).max(5000) },
    async ({ rows }) => {
      const db = getDb();
      const look = db.prepare("select p.id, p.linkedin from identities i join people p on p.id = i.person_id where i.kind = 'email' and i.value = ?");
      const owner = db.prepare("select person_id from identities where kind = 'linkedin' and value = ?");
      const set = db.prepare("update people set linkedin = ? where id = ? and (linkedin is null or linkedin = '')");
      const ident = db.prepare("insert or ignore into identities (kind, value, person_id) values ('linkedin', ?, ?)");
      const r = { filled: 0, had: 0, unknown: 0, taken: 0, bad: 0 };
      for (const row of rows) {
        const slug = liSlug(row.linkedin);
        if (!slug) { r.bad++; continue; }
        const p = look.get(row.email.trim().toLowerCase()) as { id: number; linkedin: string | null } | undefined;
        if (!p) { r.unknown++; continue; }
        if (p.linkedin) { r.had++; continue; }
        const o = owner.get(slug) as { person_id: number } | undefined;
        if (o && o.person_id !== p.id) { r.taken++; continue; }
        set.run(slug, p.id);
        ident.run(slug, p.id);
        r.filled++;
      }
      return text(r);
    },
  );

  s.tool(
    "import_event_guests",
    "Add people from another host's event guest list (e.g. a Luma event) to the hub, with the event as a membership. Matches existing people by Luma id, LinkedIn or email. Never sends anything.",
    {
      event: z.string().describe("Event name"),
      date: z.string().optional().describe("YYYY-MM-DD"),
      guests: z.array(z.object({ name: z.string(), email: z.string().optional(), luma_user_id: z.string().optional(), linkedin: z.string().optional(), website: z.string().optional(), bio: z.string().optional(), role: z.string().optional() })).max(1000),
    },
    async (a) => text(importEventGuests(getDb(), { name: a.event, date: a.date }, a.guests)),
  );

  s.tool(
    "event_notes",
    "Personal notes to an event's guests (Ready to send > Event filter in the app). Without event: the events that have notes, with counts. With event (id from that list): every note with person id, group (guest = signed up, interested = said yes but not on the list, talked = already had a call), email, subject, draft, angle, the fellow guest named (meet), the context used, ticked, state (draft or sent) and lint flags.",
    { event: z.string().optional(), group: z.enum(["guest", "interested", "talked"]).optional(), state: z.enum(["draft", "sent"]).optional(), limit: z.number().max(500).optional() },
    async (a) => {
      if (!a.event) return text(noteEvents(getDb()));
      const all = listNotes(getDb(), a.event);
      const notes = all.filter((n) => (!a.group || n.grp === a.group) && (!a.state || n.state === a.state));
      return text({ total: all.length, drafts: all.filter((n) => n.state === "draft").length, sent: all.filter((n) => n.state === "sent").length, notes: notes.slice(0, a.limit ?? 500).map(({ context, ...n }) => n) });
    },
  );

  s.tool(
    "event_notes_load",
    "Add or replace draft notes for an event's guests (never sends). Finds each person by email; anyone not in the hub yet is added as a guest of the event. A note already sent is never replaced.",
    {
      event: z.string().describe("Event id, e.g. 2026-12-14-after-hours-at-no-more-ai-investors-operators"),
      event_name: z.string(),
      date: z.string().optional(),
      notes: z.array(z.object({ email: z.string(), name: z.string(), grp: z.enum(["guest", "interested", "talked"]), subject: z.string(), draft: z.string(), angle: z.string().optional(), meet: z.string().optional(), context: z.string().optional(), check: z.boolean().optional() })).max(500),
    },
    async (a) => text(loadNotes(getDb(), { id: a.event, name: a.event_name, date: a.date }, a.notes)),
  );

  s.tool(
    "event_note_save",
    "Edit one event note: draft text, subject, or tick. Ishaan writes as I; no em or en dashes; never quote their words back.",
    { event: z.string(), id: z.number(), text: z.string().optional(), subject: z.string().optional(), check: z.boolean().optional() },
    async (a) => text(saveNote(getDb(), a.id, a.event, { draft: a.text, subject: a.subject, checked: a.check }, "Claude") ?? { id: a.id, saved: true }),
  );

  s.tool(
    "event_notes_send",
    "SENDS REAL EMAILS: each named note goes as a new email from ishaan@techbrig.co to the guest. Only call after Ishaan has said to send these specific notes in this conversation. Takes ids only (no send-all).",
    { event: z.string(), ids: z.array(z.number()).min(1) },
    async (a) => {
      loadSharedEnv();
      return text(await sendNotes(getDb(), a.event, a.ids, "Claude (MCP)"));
    },
  );

  s.tool(
    "auto_invite",
    "Plain yeses or info requests answering the Dec 14 invite get the Luma link, a TechBrig note with a line on their company, and the events page when asked. Runs by itself every 10 minutes; dry_run shows what it would send without sending.",
    { dry_run: z.boolean().optional() },
    async (a) => text(await autoInvite(getDb(), () => {}, a.dry_run ?? true)),
  );

  s.tool(
    "event_replies",
    "Every other reply in a Dec 14 invite thread: registered / colleague / logistics / can't make it get a short reply sent (CC Ishaan), unsubscribes are blocklisted, declines and auto replies get nothing, anything substantive is drafted and emailed to Ishaan unsent. Runs by itself every 10 minutes; dry_run (default) shows what it would do.",
    { dry_run: z.boolean().optional(), since: z.string().optional().describe("Dry runs only: look at replies since this ISO time instead of the live start") },
    async (a) => text(await eventReplies(getDb(), () => {}, a.dry_run ?? true, a.since)),
  );

  s.tool(
    "invite_reminders",
    "Dec 14: who got the Luma link after asking for it but is not on the Luma guest list yet, and the reminder each would get. Runs by itself once a day after 10am; dry_run (default) only shows it.",
    { dry_run: z.boolean().optional() },
    async (a) => text(await inviteReminders(getDb(), () => {}, { dryRun: a.dry_run ?? true, force: true })),
  );

  s.tool("list_campaigns", "Instantly campaigns with lead counts, mailboxes and links.", {}, async () =>
    text(campaigns().map((c) => ({ ...c, active: c.status === 1, link: campaignUrl(c.id) }))),
  );

  s.tool("sync", "Pull every Instantly campaign, lead and reply plus new Gmail, and move statuses forward automatically. Takes a few minutes.", {}, async () => {
    loadSharedEnv();
    return text({ instantly: await syncInstantly(getDb()), gmail: await syncGmail(getDb()) });
  });

  s.tool(
    "apollo_search",
    "Free Apollo people search. Saves the results as a search in the app (Searches tab) and returns its link. Does not spend credits.",
    { title: z.string().describe("Short name for the search"), titles: z.array(z.string()).optional(), locations: z.array(z.string()).optional(), keywords: z.string().optional(), seniorities: z.array(z.string()).optional(), sizes: z.array(z.string()).optional(), per_page: z.number().max(100).optional() },
    async (a) => {
      loadSharedEnv();
      const r = await peopleSearch(a);
      const id = saveSearch(getDb(), a.title, "apollo", { ...a, total: r.total }, r.people, "Claude");
      return text({ search_id: id, link: `${APP()}/searches/${id}`, total_in_apollo: r.total, results: r.people.map((p, idx) => ({ idx, ...p })) });
    },
  );

  s.tool("find_similar", "Free Apollo search for people like this person (same kind of title, same area). Saves it in Searches.", { id: z.number(), keywords: z.string().optional() }, async ({ id, keywords }) => {
    loadSharedEnv();
    const p = getDb().prepare("select full_name, title, location, company from people where id = ?").get(id) as { full_name: string; title: string | null; location: string | null; company: string | null } | undefined;
    if (!p) return text("Not found");
    const r = await findSimilar(p, keywords);
    const sid = saveSearch(getDb(), `Like ${p.full_name} (${r.label})`, "apollo", { ...r.params, total: r.total, widened: r.label }, r.people, "Claude");
    return text({ search_id: sid, link: `${APP()}/searches/${sid}`, matched_on: r.label, total_in_apollo: r.total, results: r.people.map((x, idx) => ({ idx, ...x })) });
  });

  s.tool(
    "enrich_search_results",
    "SPENDS ONE APOLLO CREDIT PER PERSON. Only call when Ishaan has explicitly said to enrich these people. Gets emails and LinkedIn for picked search results and adds them to People.",
    { search_id: z.number(), idxs: z.array(z.number()) },
    async ({ search_id, idxs }) => {
      loadSharedEnv();
      return text(await enrichResults(getDb(), search_id, idxs));
    },
  );

  s.tool("list_events", "Luma events with guest counts.", {}, async () => text(eventsList()));

  s.tool("event_attendees", "People at one event, optionally only one kind (Founder, Investor, Operator, Advisor, Student, Other).", { event_id: z.string(), who: z.string().optional() }, async ({ event_id, who }) => {
    const d = eventPeople(event_id, who);
    return text({ event: d.event, by_who: d.byWho, people: d.rows.slice(0, 300).map((r) => ({ id: r.id, name: r.full_name, title: r.title, company: r.company, email: r.email, who: r.who, state: r.state, status: r.status })) });
  });

  s.tool("list_clients", "Current clients and their contacts.", {}, async () => text(clientsWithPeople()));

  s.tool(
    "add_client_contact",
    "Add a person to a client (creates the client if it doesn't exist).",
    { client: z.string(), name: z.string(), email: z.string().optional(), linkedin: z.string().optional(), role: z.string().optional() },
    async (a) => {
      const db = getDb();
      db.prepare("insert into clients (name) values (?) on conflict (name) do nothing").run(a.client);
      const { id: cid } = db.prepare("select id from clients where name = ?").get(a.client) as { id: number };
      const { upsertPerson } = await import("@/lib/people");
      const pid = upsertPerson(db, { full_name: a.name, email: a.email, linkedin: a.linkedin, company: a.client, ids: a.email || a.linkedin ? [] : [{ kind: "client-contact", value: `${a.client}:${a.name}` }] });
      if (pid) db.prepare("update people set client_id = ?, client_role = ? where id = ?").run(cid, a.role ?? null, pid);
      return text({ person_id: pid, client_id: cid });
    },
  );

  // ---- Ready to send: the morning follow-up queue. Same rows as contacts.techbrig.co/ready.
  const readyView = (i: ReadyItem, full: boolean) => ({
    id: i.id,
    name: i.name,
    company: i.company,
    lane: i.lane,
    step: i.step ? `${i.step} of ${i.max_steps}` : null,
    due_on: i.due_on,
    campaign: i.campaign,
    restaurant: i.restaurant,
    days_since_our_last: i.days_since_out,
    days_since_theirs: i.days_since_in,
    via: i.via,
    can_send: i.can_send,
    from_mailbox: i.mailbox,
    to: i.to,
    subject: i.subject,
    cc: i.cc,
    signer: i.signer,
    checked: i.checked,
    draft: i.draft,
    draft_source: i.draft_source,
    lint_flags: i.flags,
    notes: i.notes,
    note: i.note,
    needs_you: i.needs_you,
    demo: i.demo,
    gmail_link: i.gmail_link,
    thread: i.thread.slice(full ? 0 : -2).map((m) => ({ at: m.at.slice(0, 16), from: m.who === "them" ? `${m.name} (them)` : `${m.name} (us)`, channel: m.channel, text: m.text.slice(0, full ? 1500 : 500) })),
    app_link: `${APP()}/ready?open=${i.id}`,
  });

  s.tool(
    "ready_queue",
    `Today's follow-ups that are due, each already drafted, from Ishaan's contacts hub (the same queue as ${"/ready"} in the app).
Lanes: waiting = they wrote last, a reply is due now, the draft is EMPTY until someone writes it (use save_draft); hot = replied with interest to a direct offer or has a bespoke demo, nudged every 2 days, up to 6 touches; event = replied to an event invite and got the dinner invite, nudged every 4 days, up to 4 touches, stops at the event; later = monthly check-in after the hot cap.
Each item: id (the person id, stable, use it in every other tool), lane, step ("2 of 5"), days since our last message and theirs, via (instantly or gmail = can be sent from here when can_send; linkedin = copy only), can_send, from_mailbox, to, subject, cc, signer (Sam or Ishaan), checked (ticked for Send selected), draft, draft_source (template, saved, empty), lint_flags (any flag blocks sending until fixed), notes, and the last messages of the thread.
Items also carry note and needs_you (set with set_note; needs_you items sort first and show at the top of the page).
Also returns counts per lane, how many need Ishaan, when the queue was last prepared (mark_prepared), who is skipped or snoozed (with reasons), coming up later, and left out with reasons.`,
    {
      lane: z.enum(["waiting", "hot", "event", "later"]).optional().describe("Only this lane"),
      full_thread: z.boolean().optional().describe("Last three messages in full instead of the last two shortened"),
      limit: z.number().max(300).optional(),
      include_coming: z.boolean().optional().describe("Also include follow-ups not due yet (due_on in the future), e.g. to send someone early. They are not ticked; send them by id."),
    },
    async (a) => {
      const q = buildQueue(getDb(), a.include_coming ? { early: true } : {});
      const items = a.lane ? q.items.filter((i) => i.lane === a.lane) : q.items;
      const sum = readySummary(q, getDb());
      return text({
        day: q.day,
        counts: q.counts,
        total_due: q.items.length,
        checked: q.items.filter((i) => i.checked).length,
        needs_you: sum.needs_you,
        prepared: sum.prepared,
        lane: a.lane ?? "all",
        items: items.slice(0, a.limit ?? 300).map((i) => readyView(i, Boolean(a.full_thread))),
        held: q.held,
        scheduled: scheduledSends(getDb()),
        coming_up: q.notDue.length,
        left_out: q.excluded.filter((e) => !/^Closed/.test(e.reason)),
        left_out_closed: q.excluded.filter((e) => /^Closed/.test(e.reason)).length,
      });
    },
  );

  s.tool(
    "save_draft",
    "Set or replace the draft for one person in the Ready to send queue (shows up in the app immediately). Use it for 'waiting' replies Claude writes, or to rewrite a templated one. Write as the item's signer: Ishaan writes as 'I' (never 'we'); Sam may say 'we'. Start with 'Hi <first name>,' and end with the signer's first name. No em or en dashes, never quote their own words back, never 'nothing to sign', no 'Fair question' openers. An empty text clears the saved draft (the template comes back). A new message in the thread makes a saved draft stale. Returns the item with its lint flags.",
    { id: z.number().describe("Person id from ready_queue"), text: z.string(), check: z.boolean().optional().describe("Also tick it for sending (only takes effect if it has no lint flags and can be sent)"), cc: z.array(z.string()).optional().describe("Extra CC addresses for this person, e.g. the colleague they handed us to. Added to the usual CC; an empty list clears them."), force: z.boolean().optional().describe("Queue this draft even if the follow-up rules would leave the person out (no lane, event timing, a call booked, a snooze, outside the window). Hard stops still apply: do-not-email, pass, unsubscribed, bounced, client, later, a no. Use only for a message Ishaan asked for.") },
    async ({ id, text: t, check, cc, force }) => {
      const db = getDb();
      saveDraft(db, id, t, "Claude", cc, force);
      if (check != null) setChecked(db, id, check);
      const it = buildQueue(db, { ids: [id], includeHeld: true }).items[0];
      return text(it ? readyView(it, false) : { id, saved: true, note: "Saved, but this person is not in today's queue (not due, or left out)" });
    },
  );

  s.tool(
    "check",
    "Tick or untick items for 'Send selected' (the same checkbox as in the app). Items with lint flags, empty drafts or no Instantly thread stay unticked.",
    { ids: z.array(z.number()), on: z.boolean() },
    async ({ ids, on }) => {
      for (const id of ids) setChecked(getDb(), id, on);
      return text({ updated: ids.length, on });
    },
  );

  s.tool(
    "schedule_send",
    "SENDS A REAL EMAIL LATER: schedules one person's current Ready-to-send draft to go out at a set time (the hub checks every 10 minutes). Only call after Ishaan has approved that exact draft and asked for it to be scheduled. If anything new lands in their thread before then, the send is cancelled. Pass cancel: true to unschedule. Scheduled items are listed under 'scheduled' in ready_queue.",
    { id: z.number(), at: z.string().optional().describe("ISO time with offset, e.g. 2026-11-20T09:00:00-05:00"), cancel: z.boolean().optional() },
    async ({ id, at, cancel }) => {
      if (!cancel && !at) return text("Pass at, or cancel: true.");
      return text(scheduleSend(getDb(), id, cancel ? null : at!, "Claude (MCP)"));
    },
  );

  s.tool(
    "send_ready",
    "SENDS REAL EMAILS through Instantly (or Gmail for Gmail threads), in each person's thread, from the thread's mailbox. Only call after Ishaan has said to send these specific items in this conversation. Pass ids, or all_checked: true to send every ticked item. Each item is re-checked first: due today, can_send, no lint flags, reply goes to the person. Gmail items go out from the connected Gmail inbox in their thread; LinkedIn items are never sent. Returns one status per item (sent, blocked, failed, skipped) with the mailbox and recipient. Sent items drop off the queue and their follow-up count moves on.",
    { ids: z.array(z.number()).optional(), all_checked: z.boolean().optional() },
    async ({ ids, all_checked }) => {
      if (!ids?.length && all_checked !== true) return text("Pass ids, or all_checked: true. Nothing was sent.");
      loadSharedEnv();
      const results = await sendReady(getDb(), ids?.length ? { ids } : { checked: true }, {}, "Claude (MCP)");
      return text({ sent: results.filter((r) => r.status === "sent").length, results });
    },
  );

  s.tool(
    "skip",
    "Hide people from the Ready queue until tomorrow (in the app too). They come back early if they write. reason shows on the page's summary line, e.g. 'not a real lead'.",
    { ids: z.array(z.number()), reason: z.string().optional() },
    async ({ ids, reason }) => text(ids.map((id) => skip(getDb(), id, reason))),
  );

  s.tool(
    "snooze",
    "Hide people from the Ready queue for some days (default 7), in the app too. They come back early if they write. reason shows on the page's summary line, e.g. 'said probably not a fit'.",
    { ids: z.array(z.number()), days: z.number().min(1).max(180).optional(), reason: z.string().optional() },
    async ({ ids, days, reason }) => text(ids.map((id) => snooze(getDb(), id, days ?? 7, reason))),
  );

  s.tool(
    "set_note",
    "Put a short note on people's cards in the Ready queue, e.g. \"Approve Sergei on Luma first\". needs_you: true moves them into the 'Needs you' group at the top with the note shown as the question, for things only Ishaan can decide. An empty note clears it. A new message from them clears it automatically. Pass id or ids.",
    { id: z.number().optional(), ids: z.array(z.number()).optional(), note: z.string(), needs_you: z.boolean().optional() },
    async ({ id, ids, note, needs_you }) => {
      const all = [...new Set([...(ids ?? []), ...(id != null ? [id] : [])])];
      if (!all.length) return text("Pass id or ids.");
      return text(all.map((x) => setNote(getDb(), x, note, needs_you ?? false, "Claude")));
    },
  );

  s.tool(
    "mark_prepared",
    "Stamp the Ready queue as prepared now (the page header shows 'Prepared by Claude at <time>'). Call it at the end of the morning run, after drafts, notes, skips and snoozes are done.",
    {},
    async () => text(markPrepared(getDb(), "Claude")),
  );

  s.tool(
    "queue_summary",
    "Read-only, small: today's Ready queue counts per lane, total due, how many are ticked to send, how many need Ishaan, and when it was last prepared. Use it to write a phone notification or a one-line status.",
    {},
    async () => {
      const db = getDb();
      const q = buildQueue(db);
      const sm = readySummary(q, db);
      return text({ day: sm.day, total_due: sm.total, counts: sm.counts, ticked: sm.ticked, needs_you: sm.needs_you, prepared_at: sm.prepared?.at ?? null, prepared_by: sm.prepared?.by ?? null, prepared_today: sm.prepared?.today ?? false, link: `${APP()}/ready` });
    },
  );

  s.tool(
    "email_digest",
    "Email today's follow-up list to Ishaan (ishaan@techbrig.co only, from his connected Gmail). The hub already sends it once a day at 8am New York; use this to resend or preview. preview true returns the text without sending.",
    { preview: z.boolean().optional() },
    async ({ preview }) => (preview ? text(digestBody(getDb())) : text(await sendDigest(getDb()))),
  );

  s.tool("bring_back", "Undo a skip or snooze.", { ids: z.array(z.number()) }, async ({ ids }) => {
    for (const id of ids) unhold(getDb(), id);
    return text({ updated: ids.length });
  });

  // ---- Client workspaces (Client): stakeholders, follow-ups, project notes. Separate from TechBrig outreach. ----
  const wsArg = z.string().describe("Workspace id, e.g. client").default("client");
  const wsCheck = (ws: string) => { if (!isWorkspace(ws)) throw new Error(`Unknown workspace ${ws}`); };
  const kindIds = KINDS.map((k) => k.id) as [string, ...string[]];

  s.tool(
    "ws_today",
    "A client workspace's daily list (default Client): open items grouped by kind (reply = they wait on Ishaan, action = his to-do, follow_up = he waits on them, check_in = adoption check-in due by cadence; check-ins with negative ids are virtual until saved), plus snoozed and done this week. Read this before adding items so nothing is duplicated.",
    { workspace: wsArg, project: z.string().optional() },
    async ({ workspace, project }) => {
      wsCheck(workspace);
      const t = wsToday(getDb(), workspace, project);
      return text({ projects: PROJECTS[workspace], open: t.items.map(({ person, ...i }) => ({ ...i, person: person ? { key: person.key, name: person.name, email: person.email } : null })), snoozed: t.snoozed.map((i) => ({ id: i.id, title: i.title, until: i.snooze_until, source: i.source })), done_this_week: t.done.map((i) => ({ id: i.id, title: i.title, source: i.source })) });
    },
  );

  s.tool("ws_people", "Stakeholders in a client workspace with role, project, check-in cadence and last contact.", { workspace: wsArg }, async ({ workspace }) => {
    wsCheck(workspace);
    return text(wsPeople(getDb(), workspace));
  });

  s.tool(
    "ws_person_upsert",
    "Add or update a stakeholder (key = short stable id like 'lydia'). Only the fields given change. For Events, data holds the structured fields shown in the sponsors and venues table (type, stage, cash_tier, category, confidence, evidence, capacity_standing, min_spend, ...) and merges key by key, e.g. data {stage: 'pitched'} moves a sponsor's stage.",
    { workspace: wsArg, key: z.string(), name: z.string().optional(), email: z.string().optional(), org: z.string().optional(), project: z.string().optional(), role: z.string().optional(), cadence_days: z.number().optional().describe("Check in every N days; omit for no check-ins"), note: z.string().optional(), data: z.record(z.string(), z.any()).optional().describe("Structured fields, merged into what is stored") },
    async ({ workspace, ...p }) => {
      wsCheck(workspace);
      upsertWsPerson(getDb(), workspace, p);
      return text({ ok: true, key: p.key });
    },
  );

  s.tool(
    "ws_person_remove",
    "Remove a person, sponsor or venue from a workspace for good (e.g. Ishaan does not want them pitched). Their items stay.",
    { workspace: wsArg, key: z.string() },
    async ({ workspace, key }) => {
      wsCheck(workspace);
      return text({ ok: true, removed: removeWsPerson(getDb(), workspace, key) });
    },
  );

  s.tool(
    "ws_touch",
    "Log the latest contact with a stakeholder (email, Teams, call). Moves their check-in clock; older dates are ignored.",
    { workspace: wsArg, key: z.string(), at: z.string().describe("ISO timestamp of the contact"), what: z.string().optional().describe("Short note, e.g. 'Emailed about report header'") },
    async ({ workspace, key, at, what }) => {
      wsCheck(workspace);
      return text({ ok: true, moved: touchWsPerson(getDb(), workspace, key, at, what) });
    },
  );

  s.tool(
    "ws_item_upsert",
    "Add or update a workspace item. Give source (gmail:<threadId>, teams:<chat>:<date>, jira:<KEY>, or a slug) so re-running never duplicates; a done item with the same source stays done. draft = the full reply text in Ishaan's voice (no em dashes, 'I' not 'we'); draft_to/cc/subject for email. gmail_draft_id when a Gmail draft was also saved. Never sends anything.",
    {
      workspace: wsArg, id: z.number().optional(), source: z.string().optional(), kind: z.enum(kindIds).optional(), project: z.string().optional(), person_key: z.string().optional(),
      title: z.string().optional(), detail: z.string().optional(), due: z.string().optional().describe("YYYY-MM-DD"), link: z.string().optional(), channel: z.enum(["email", "teams", "jira", "call", "other"]).optional(),
      draft: z.string().optional(), draft_to: z.string().optional(), draft_cc: z.string().optional(), draft_subject: z.string().optional(), gmail_draft_id: z.string().optional(),
      status: z.enum(["open", "done", "snoozed"]).optional(), snooze_until: z.string().optional(),
    },
    async ({ workspace, ...it }) => {
      wsCheck(workspace);
      return text(upsertWsItem(getDb(), workspace, it as Parameters<typeof upsertWsItem>[2]));
    },
  );

  s.tool(
    "ws_item_status",
    "Mark workspace items done, open (bring back) or snoozed (days, default 3).",
    { workspace: wsArg, ids: z.array(z.number()), status: z.enum(["open", "done", "snoozed"]), days: z.number().optional() },
    async ({ workspace, ids, status, days }) => {
      wsCheck(workspace);
      setItemStatus(getDb(), workspace, ids, status, days);
      return text({ ok: true });
    },
  );

  s.tool(
    "ws_docs",
    "Project notes in a client workspace. Without slug: the list (slug, title, updated). With slug: the full note.",
    { workspace: wsArg, slug: z.string().optional() },
    async ({ workspace, slug }) => {
      wsCheck(workspace);
      const docs = wsDocs(getDb(), workspace);
      return text(slug ? docs.find((d) => d.slug === slug) ?? "Not found" : docs.map((d) => ({ slug: d.slug, title: d.title, project: d.project, updated_at: d.updated_at })));
    },
  );

  s.tool(
    "ws_doc_set",
    "Create or replace a project note (markdown). Keep the copy in claude-brain/workspaces/<ws>/ in step.",
    { workspace: wsArg, slug: z.string(), title: z.string(), body: z.string(), project: z.string().optional() },
    async ({ workspace, ...d }) => {
      wsCheck(workspace);
      setWsDoc(getDb(), workspace, d);
      return text({ ok: true });
    },
  );

  s.tool(
    "ws_import",
    "Load a whole workspace in one call: people (key, name, email, org, project, role, cadence_days, last_contact_at, last_contact, note), docs (slug, title, body markdown, project) and items (same fields as ws_item_upsert, with source). Repeatable: people and docs are replaced, items dedupe on source, done items stay done.",
    { workspace: wsArg, data: z.string().describe("JSON string {people, docs, items}") },
    async ({ workspace, data }) => {
      wsCheck(workspace);
      return text(importWorkspace(getDb(), workspace, JSON.parse(data)));
    },
  );

  s.tool("ws_mark_prepared", "Stamp the workspace's Today page with 'prepared <time>' at the end of a daily run.", { workspace: wsArg }, async ({ workspace }) => {
    wsCheck(workspace);
    getDb().prepare("insert into app_state (key, value) values (?, ?) on conflict (key) do update set value = excluded.value").run(`ws_prepared_${workspace}`, new Date().toISOString());
    return text({ ok: true });
  });

  // ---- Action items from call recaps (Fireflies, Read AI, Gemini notes, Otter, Fathom). ----
  const actionWs = z.enum(["techbrig", "client"]).describe("techbrig = calls whose recaps reach ishaan@techbrig.co; client = Client's projects (second-inbox@example.com)");
  const actionCheck = (ws: string) => {
    if (!isActionWorkspace(ws)) throw new Error(`unknown workspace ${ws}`);
  };

  s.tool("meetings_filed", "Recap sources already filed in the last N days (e.g. 'gmail:<threadId>'), so a run can skip them. Also the open counts.", { workspace: actionWs, days: z.number().default(30) }, async ({ workspace, days }) => {
    actionCheck(workspace);
    const db = getDb();
    return text({ filed: meetingSources(db, workspace, days), counts: actionCounts(db, workspace) });
  });

  s.tool(
    "meeting_upsert",
    "File one call from its emailed recap with its action items. source = 'gmail:<threadId>' of the recap email; re-filing the same source updates the call and adds only new items (ticked items never come back). mine = true when the item is Ishaan's (or 'Ishaan' / 'TechBrig' / 'I' in the recap). Write items as short imperative lines naming what and for whom; keep owners' names as the recap gives them.",
    {
      workspace: actionWs,
      source: z.string(),
      tool: z.enum(["fireflies", "readai", "gemini", "otter", "fathom", "other"]).optional(),
      title: z.string(),
      held_at: z.string().optional().describe("ISO date or timestamp of the call"),
      project: z.string().optional().describe("client only: alpha | beta | gamma"),
      attendees: z.string().optional().describe("Comma-separated names"),
      summary: z.string().optional().describe("Two to four plain sentences: what was decided"),
      link: z.string().optional().describe("Gmail link to the recap email"),
      actions: z.array(z.object({ text: z.string(), owner: z.string().optional(), mine: z.boolean().optional(), due: z.string().optional().describe("YYYY-MM-DD") })).default([]),
    },
    async ({ workspace, ...m }) => {
      actionCheck(workspace);
      return text(upsertMeeting(getDb(), workspace, m));
    },
  );

  s.tool("actions_list", "Action items by call, newest first. show: mine (Ishaan's open items), all (every open item), done.", { workspace: actionWs, show: z.enum(["mine", "all", "done"]).default("mine"), project: z.string().optional() }, async ({ workspace, show, project }) => {
    actionCheck(workspace);
    return text(actionList(getDb(), workspace, show, project).map((m) => ({ title: m.title, held_at: m.held_at, source: m.source, actions: m.actions.map((a) => ({ id: a.id, text: a.text, owner: a.owner, mine: !!a.mine, due: a.due, status: a.status })) })));
  });

  s.tool("action_status", "Tick action items done, reopen them, or drop ones that are not Ishaan's to do. Use done only when an email or later recap shows it happened.", { workspace: actionWs, ids: z.array(z.number()), status: z.enum(["open", "done", "dropped"]), note: z.string().optional() }, async ({ workspace, ids, status, note }) => {
    actionCheck(workspace);
    setActionStatus(getDb(), workspace, ids, status, note);
    return text({ ok: true });
  });

  return s;
}

async function handle(req: Request) {
  if (!allowed(req)) return new Response("Unauthorized", { status: 401 });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server().connect(transport);
  return transport.handleRequest(req);
}

export { handle as GET, handle as POST, handle as DELETE };
