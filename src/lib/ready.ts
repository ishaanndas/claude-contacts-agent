import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.ts";
import { newPart } from "./text.ts";
import { addTouch, isOwnEmail } from "./people.ts";
import { loadOwnAddresses } from "./instantly.ts";
import {
  BLOCKED, CALENDAR, DEMOS, EVENT, EVENT_CAMPAIGNS, EVENT_STEPS, HOT_CAMPAIGNS, HOT_DEMO, HOT_PLAIN, LANES, LATER_STEPS,
  NOT_OWN_DEMO, SAM_MAILBOX, RESTAURANT_CAMPAIGNS, RESTAURANT_CC, OWNER_CC, greeting, type Ctx, type LaneId,
} from "./followup-config.ts";
import { lint } from "./ready-lint.ts";
import { sendGmailReply } from "./gmail.ts";
export { lint };

// Ready to send: every follow-up that is due today, with its draft, in one queue.
// The hub DB is the one source of truth: drafts, ticks, skips, snoozes and sends live in
// ready_state / ready_sends, so the page and the MCP tools always agree.
// Nothing here runs on a timer. sendReady only runs from the page's Send button or the
// MCP send_ready tool.

export type Transport = "instantly" | "gmail" | "linkedin" | "none";

export type ThreadMsg = { at: string; who: "them" | "us"; name: string; channel: string; subject: string | null; text: string };

export type ReadyItem = {
  id: number; // the person id; stable across days
  name: string;
  first: string;
  company: string | null;
  email: string | null;
  lane: LaneId;
  lane_label: string;
  step: number | null; // which follow-up this would be (1 = first after our answer)
  max_steps: number | null;
  touches: number; // our messages since their last reply (or since the lane's start)
  days_since_out: number | null;
  days_since_in: number | null;
  due_on: string | null;
  campaign: string | null;
  restaurant: boolean;
  last_in_at: string | null; // their latest real message
  last_out_at: string | null; // our latest message
  via: Transport;
  can_send: boolean;
  mailbox: string | null;
  subject: string | null;
  cc: string[];
  to: string | null;
  signer: string;
  reply_to: string | null; // Instantly email id of THEIR latest received email (never ours)
  gmail_link: string | null;
  linkedin: string | null;
  demo: string | null;
  calendar: string | null;
  draft: string;
  draft_source: "template" | "saved" | "empty";
  draft_by: string | null;
  checked: boolean;
  flags: string[];
  notes: string[];
  note: string | null; // set by Claude or Ishaan (set_note); clears when they write
  needs_you: boolean; // a question only Ishaan can answer; shown at the top
  template_key: string | null; // items with the same key share one wording (grouped view)
  template_preview: string | null; // that wording with <placeholders>
  thread: ThreadMsg[];
};

export type Held = { id: number; name: string; until: string; kind: "skip" | "snooze"; reason: string | null; at: string | null };

export type Excluded = { id: number; name: string; company: string | null; reason: string };

type Touch = { id: number; at: string; channel: string; dir: "in" | "out"; subject: string | null; body: string | null; ref: string | null; data: any };

const DAY = 86400_000;
export const etDate = (d: Date | string) => new Date(d).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const today = () => etDate(new Date());

// --- Helpers ----------------------------------------------------------------------
const parse = (s: string | null) => {
  try {
    return s ? JSON.parse(s) : {};
  } catch {
    return {};
  }
};
const isReal = (t: Touch) => t.dir === "in" && !t.data.auto && ["email", "gmail", "linkedin"].includes(t.channel);
const cleanCompany = (c: string | null) => {
  if (!c) return null;
  const v = c.replace(/\s*\(.*?\)\s*/g, " ").replace(/,?\s+(LLC|L\.L\.C\.|Inc\.?|Corp\.?|Ltd\.?|LP|LLP)\s*$/i, "").replace(/\s+-\s+.*$/, "").trim();
  if (!v || /^[\w.-]+\.(com|co|io|ai|net|org|vc|us)$/i.test(v)) return null; // a bare domain, not a name
  return v;
};
const signerFor = (db: DatabaseSync, mailbox: string | null) => {
  if (!mailbox) return "Ishaan";
  if (SAM_MAILBOX.test(mailbox)) return "Sam";
  const r = db.prepare("select name from mailboxes where email = ?").get(mailbox) as { name: string | null } | undefined;
  return r?.name && /^sam/i.test(r.name) ? "Sam" : "Ishaan";
};
const reSubject = (s: string | null) => (s ? (/^re:/i.test(s.trim()) ? s.trim() : `Re: ${s.trim()}`) : "Re:");
const lastTouchKey = (ts: Touch[]) => (ts.length ? `${ts[ts.length - 1].at}#${ts[ts.length - 1].id}` : "");

// The name Ishaan used last time ("Hi Sam,"), else their first name.
// Titles never count as a first name ("Hi Dr.," / "Dr. Alex B" -> Alex).
const TITLE = /^(dr|mr|mrs|ms|miss|prof|sir)\.?$/i;

function firstName(p: { first_name: string | null; full_name: string }, outs: Touch[], override?: string) {
  if (override) return override;
  for (const t of [...outs].reverse()) {
    const m = newPart(t.body).match(/^\s*(?:hi|hello|hey|dear)\s+([A-Z][\p{L}'.-]{1,20}(?: [A-Z][\p{L}'.-]{1,20})?)\s*,/u);
    const name = m?.[1].split(" ").filter((w) => !TITLE.test(w)).join(" ");
    if (name && !/^(there|all|team|everyone)$/i.test(name)) return name;
  }
  const words = [p.first_name, p.full_name].flatMap((n) => (n || "").split(/\s+/)).map((w) => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "")).filter((w) => w.length > 1 && !TITLE.test(w));
  const f = words[0] ?? "";
  return f ? f[0].toUpperCase() + f.slice(1) : "there";
}

function laneOfCampaign(name: string | null): LaneId | null {
  if (!name) return null;
  if (EVENT_CAMPAIGNS.some((r) => r.test(name))) return "event";
  if (HOT_CAMPAIGNS.some((r) => r.test(name))) return "hot";
  return null;
}

function demoFor(emails: string[], outs: Touch[]) {
  for (const e of emails) if (DEMOS[e]) return { ...DEMOS[e], configured: true };
  // Any techbrig.co/demos/ link already sent to them (newest first).
  for (const t of [...outs].reverse()) {
    const links = [...newPart(t.body).matchAll(/https?:\/\/(?:www\.)?techbrig\.co\/demos\/[A-Za-z0-9_/?=&.-]+/g)]
      .map((m) => m[0].replace(/[.,)]+$/, "").replace(/[?&]tour=1$/, ""))
      .filter((l) => !NOT_OWN_DEMO.some((r) => r.test(l)));
    if (links.length) {
      const url = links[links.length - 1].replace(/^https?:\/\/techbrig/, "https://www.techbrig");
      return { url, label: null as string | null, restaurant: false, name: undefined as string | undefined, configured: false, sentAt: t.at };
    }
  }
  return null;
}

// They wrote last: a reply is still owed even if they mentioned a later date.
const waitingFor = (lastIn: Touch, lastOut: Touch | undefined) => !lastOut || lastIn.at > lastOut.at;

// --- The queue --------------------------------------------------------------------
export function buildQueue(db: DatabaseSync, opts: { lane?: LaneId; includeHeld?: boolean; ids?: number[]; day?: string; early?: boolean } = {}) {
  loadOwnAddresses(db);
  const day = opts.day ?? today();
  const nowIso = new Date().toISOString();
  const campName = new Map((db.prepare("select id, name from campaigns").all() as { id: string; name: string }[]).map((c) => [c.id, c.name]));
  const people = db
    .prepare(
      `select p.id, p.full_name, p.first_name, p.company, p.email, p.linkedin, p.status, p.client_id, p.last_in_at, p.last_out_at
         from people p
        where p.last_in_at is not null
          and max(p.last_in_at, coalesce(p.last_out_at,'')) > strftime('%Y-%m-%dT%H:%M:%fZ','now','-${LANES.later.windowDays} days')
          ${opts.ids?.length ? `and p.id in (${opts.ids.map(Number).join(",")})` : ""}`,
    )
    .all() as { id: number; full_name: string; first_name: string | null; company: string | null; email: string | null; linkedin: string | null; status: string; client_id: number | null; last_in_at: string; last_out_at: string | null }[];
  const touchQ = db.prepare("select id, at, channel, dir, subject, body, ref, data from touches where person_id = ? order by at asc, id asc");
  const emailQ = db.prepare("select value from identities where person_id = ? and kind = 'email'");
  const campsQ = db.prepare("select m.ref_id, m.state from memberships m where m.person_id = ? and m.kind = 'campaign'");
  const stateQ = db.prepare("select * from ready_state where person_id = ?");
  const inboxes = new Set((db.prepare("select email from mail_accounts").all() as { email: string }[]).map((a) => a.email.toLowerCase()));

  const items: ReadyItem[] = [];
  const excluded: Excluded[] = [];
  const held: Held[] = [];
  const notDue: { id: number; name: string; lane: LaneId; due_on: string }[] = [];

  for (const p of people) {
    const ex = (reason: string) => excluded.push({ id: p.id, name: p.full_name, company: p.company, reason });
    const emails = [...new Set([p.email, ...(emailQ.all(p.id) as { value: string }[]).map((r) => r.value)].filter((e): e is string => !!e).map((e) => e.toLowerCase()))];
    const all = (touchQ.all(p.id) as any[]).map((t) => ({ ...t, data: parse(t.data) })) as Touch[];
    const past = all.filter((t) => t.at <= nowIso);
    const real = past.filter(isReal);
    const lastIn = real[real.length - 1];
    if (!lastIn) continue;
    // Our messages: no calendar entries, no signature-only copies, one per burst.
    const outs: Touch[] = [];
    for (const t of past) {
      if (t.dir !== "out" || t.channel === "meeting" || newPart(t.body).length < 25) continue;
      const prev = outs[outs.length - 1];
      if (prev && Math.abs(Date.parse(t.at) - Date.parse(prev.at)) < 20 * 60_000 && (prev.subject || "").replace(/^re:\s*/i, "") === (t.subject || "").replace(/^re:\s*/i, "")) continue;
      outs.push(t);
    }
    const lastOut = outs[outs.length - 1];
    const waiting = !lastOut || lastIn.at > lastOut.at;
    if (waiting && Date.now() - Date.parse(lastIn.at) > LANES.waiting.windowDays * DAY) continue;
    if (!waiting && Date.now() - Date.parse(lastOut.at) > LANES.later.windowDays * DAY) continue;

    // Hard stops, in every lane.
    if (emails.some((e) => BLOCKED.includes(e))) { ex("On the do-not-email list"); continue; }
    if (["pass", "unsubscribed", "bounced"].includes(p.status)) { ex(`Closed (${p.status === "unsubscribed" ? "do not contact" : p.status})`); continue; }
    if (p.status === "client" || p.client_id) { ex("Already a client"); continue; }
    if (p.status === "later") { ex("Said not now (Reconnect later)"); continue; }
    if (["no", "unsubscribe"].includes(lastIn.data.cls)) { ex(`Last reply was a ${lastIn.data.cls === "no" ? "no" : "remove me"}`); continue; }
    // "Reconnect in January": a timed ask the classifier read as a plain reply. Never nudge it.
    const later = newPart(lastIn.body).match(/\b(reconnect|circle back|touch base|follow up|talk|revisit|check back|reach out)\b[^.?!\n]{0,40}\b(in|after|early|next|around)\s+(january|february|march|april|may|june|july|august|september|october|november|december|q[1-4]|the new year|new year|next year|the spring|the summer|the fall|a few months)/i);
    if (lastIn.dir === "in" && later && !waitingFor(lastIn, lastOut)) { ex(`They asked to reconnect later ("${later[0].slice(0, 60)}")`); continue; }
    const upcoming = all.find((t) => t.channel === "meeting" && t.at > nowIso);
    if (upcoming) { ex(`Call coming up ${upcoming.at.slice(0, 10)}`); continue; }

    // Lane.
    const outsSinceIn = outs.filter((t) => t.at > lastIn.at);
    const demo = demoFor(emails, outs);
    const threadCamp = (() => {
      const c = lastIn.data.campaign || (lastIn.data.thread && all.find((t) => t.data.thread === lastIn.data.thread && t.data.campaign)?.data.campaign);
      return c ? (campName.get(c) ?? null) : null;
    })();
    const memberCamps = (campsQ.all(p.id) as { ref_id: string; state: string | null }[]).map((m) => ({ name: campName.get(m.ref_id) ?? null, replied: m.state === "Replied" }));
    let lane: LaneId | null = null;
    let campaign = threadCamp;
    if (waiting) lane = "waiting";
    else if (demo) lane = "hot";
    // Our last note was the event invite: that is what a follow-up is about.
    else if (lastOut && (newPart(lastOut.body).includes(EVENT.luma.replace(/^https?:\/\//, "")) || /dinner on (Wednesday, )?December 2/i.test(newPart(lastOut.body)))) lane = "event";
    else lane = laneOfCampaign(threadCamp);
    if (!lane) {
      const pick = [...memberCamps.filter((m) => m.replied), ...memberCamps].find((m) => laneOfCampaign(m.name));
      if (pick) ((lane = laneOfCampaign(pick.name)), (campaign = pick.name));
    }
    if (!campaign) campaign = memberCamps.find((m) => m.replied)?.name ?? memberCamps[0]?.name ?? null;
    if (!lane && [lastIn.subject, lastOut?.subject].some((x) => x && /AI mixer|\bmixer\b|dinner on Dec 2|East Village/i.test(x))) ((lane = "event"), (campaign = campaign ?? "Event invite (no campaign on record)"));
    if (!lane) { ex(`No lane: ${campaign ? `campaign "${campaign}" is not a follow-up campaign` : "not from a campaign (Gmail or LinkedIn only)"}`); continue; }
    const notes: string[] = [];

    // Calls: a call after their last reply means the next note needs a person, not a template.
    const callAfter = all.find((t) => t.channel === "meeting" && t.at > lastIn.at && t.at <= nowIso);
    if (lane !== "waiting" && callAfter) { ex(`Had a call on ${callAfter.at.slice(0, 10)} after their last reply`); continue; }
    if (lane !== "waiting" && p.status === "meeting") notes.push("Status is Meeting: a call was booked at some point");

    // Touches and cadence.
    let touches = outsSinceIn.length;
    let step: number | null = null;
    let maxSteps: number | null = null;
    let dueOn: string | null = null;
    if (lane === "hot" || lane === "later") {
      // A demo sent after their reply starts the count (earlier notes were about something else).
      const demoAt = demo && "sentAt" in demo && demo.sentAt && demo.sentAt > lastIn.at ? demo.sentAt : null;
      const firstDemo = demo ? outsSinceIn.find((t) => newPart(t.body).includes("techbrig.co/demos/")) : undefined;
      const anchor = firstDemo?.at ?? demoAt;
      if (anchor) touches = outsSinceIn.filter((t) => t.at >= anchor).length;
      const closed = outsSinceIn.length && /(close the loop|last note from me|i'?ll stop here|won'?t keep following up)/i.test(newPart(lastOut.body));
      if (lane === "hot" && (touches >= LANES.hot.maxTouches || closed)) {
        lane = "later";
        notes.push(closed ? "Our last note closed the loop, so this is a monthly check-in now" : `Past ${LANES.hot.maxTouches} touches since their reply, so monthly now`);
      }
    }
    if (lane === "later") {
      // Later touches count from when they moved to this lane: notes 30+ days apart after the cap.
      const gaps = outsSinceIn.filter((t, i) => i > 0 && Date.parse(t.at) - Date.parse(outsSinceIn[i - 1].at) > 25 * DAY).length;
      if (gaps >= LANES.later.maxTouches) { ex(`Done: ${LANES.later.maxTouches} monthly check-ins sent`); continue; }
      step = gaps + 1;
      maxSteps = LANES.later.maxTouches;
      dueOn = addDays(etDate(lastOut.at), LANES.later.everyDays);
    } else if (lane === "hot") {
      step = Math.max(1, touches);
      maxSteps = LANES.hot.maxTouches - 1;
      dueOn = addDays(etDate(lastOut.at), LANES.hot.everyDays);
    } else if (lane === "event") {
      if (day >= EVENT.until) { ex("Event lane: the event date has passed"); continue; }
      if (lastOut.at.slice(0, 10) < EVENT.invitedSince) { ex(`Event lane: no invite to ${EVENT.name} sent yet`); continue; }
      const anchor = lastIn.at > EVENT.invitedSince ? lastIn.at : EVENT.invitedSince;
      touches = outsSinceIn.filter((t) => t.at >= anchor).length;
      if (touches >= LANES.event.maxTouches) { ex(`Event lane: ${LANES.event.maxTouches} touches sent, stopping`); continue; }
      step = Math.max(1, touches);
      maxSteps = LANES.event.maxTouches - 1;
      dueOn = addDays(etDate(lastOut.at), LANES.event.everyDays);
    }
    if (opts.lane && opts.lane !== lane) continue;

    // How it would go out.
    const lastChannel = waiting ? lastIn.channel : lastOut.channel;
    let via: Transport = lastChannel === "gmail" ? "gmail" : lastChannel === "linkedin" ? "linkedin" : "instantly";
    const theirInstantly = real.filter((t) => t.ref?.startsWith("instantly:") && !isOwnEmail(t.data.from)).reverse();
    const thread = !waiting ? lastOut.data.thread : lastIn.data.thread;
    const replyTo = via === "instantly" ? (theirInstantly.find((t) => t.data.thread && t.data.thread === thread) ?? theirInstantly[0]) : undefined;
    // Their latest received email: Instantly sends the reply to its sender. Never one of ours.
    let mailbox: string | null = null;
    let subject: string | null = null;
    let to: string | null = null;
    let gmailLink: string | null = null;
    let gmailRef: string | null = null; // the gmail touch we reply under (thread + Message-ID)
    if (via === "instantly") {
      if (!replyTo) {
        if (lane !== "waiting") { ex(`They never replied in an Instantly thread (their last "reply" was ${lastIn.channel}: ${lastIn.subject ?? "no subject"})`); continue; }
        via = "none";
        notes.push("No email from them in Instantly to reply to");
      } else {
        mailbox = replyTo.data.mailbox ?? null;
        subject = reSubject(replyTo.subject);
        to = replyTo.data.from || replyTo.data.lead || p.email;
        if (thread && replyTo.data.thread !== thread) notes.push("Our last note went in another thread; this replies in the thread they last wrote in");
        if (!mailbox) ((via = "none"), notes.push("Unknown sending mailbox"));
      }
    } else if (via === "gmail") {
      const g = [...past].reverse().find((t) => t.channel === "gmail");
      mailbox = g?.data.mailbox ?? "ishaan@techbrig.co";
      subject = reSubject(g?.subject ?? null);
      to = (!waiting ? lastIn.data.from : lastIn.data.from) || p.email;
      if (g?.data.thread) gmailLink = `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(mailbox!)}#all/${g.data.thread}`;
      if (g?.data.thread && inboxes.has(mailbox!.toLowerCase())) gmailRef = g.ref;
      else notes.push(`Gmail thread in ${mailbox}, which is not connected: copy it or connect that inbox`);
    } else if (via === "linkedin") {
      notes.push("LinkedIn message: copy it and send on LinkedIn");
    }
    const signer = via === "instantly" ? signerFor(db, mailbox) : "Ishaan";

    // Restaurant? Calendar and CC follow.
    const restaurant = Boolean((demo && demo.restaurant) || [campaign, threadCamp, ...memberCamps.filter((m) => m.replied).map((m) => m.name)].some((n) => n && RESTAURANT_CAMPAIGNS.some((r) => r.test(n))));
    let cc = lane === "event" ? [] : [...OWNER_CC, ...(restaurant ? RESTAURANT_CC : [])];
    const first = firstName(p, outs, demo?.name);
    if (!/^[A-Z]/.test(first) || first.length < 2) notes.push(`Check the first name ("${first}")`);
    const company = cleanCompany(p.company);
    const ctx: Ctx = {
      first,
      company,
      demo: demo?.url || null,
      label: demo?.label || company || "the",
      cal: restaurant ? CALENDAR.restaurant : CALENDAR.default,
      sam: signer === "Sam",
      restaurant,
      luma: EVENT.luma,
      when: EVENT.when,
      where: EVENT.where,
    };

    // Draft: a saved one (if nothing new has happened since), else the step's template.
    const st = stateQ.get(p.id) as Record<string, any> | undefined;
    // Extra CC for this person, e.g. the colleague they handed us to (save_draft cc).
    const extra = String(st?.cc_extra ?? "").split(",").map((x) => x.trim().toLowerCase()).filter((x) => x.includes("@") && !cc.includes(x));
    if (extra.length) cc = [...cc, ...extra];
    const basis = lastTouchKey(past);
    let draft = "";
    let source: ReadyItem["draft_source"] = "empty";
    let templateKey: string | null = null;
    let templatePreview: string | null = null;
    if (lane !== "waiting" && step) {
      const setName = lane === "event" ? "event" : lane === "later" ? "later" : ctx.demo ? "hot-demo" : "hot-plain";
      const set = { event: EVENT_STEPS, later: LATER_STEPS, "hot-demo": HOT_DEMO, "hot-plain": HOT_PLAIN }[setName];
      const n = Math.min(step, set.length);
      const tpl = set[n - 1];
      const generic: Ctx = { ...ctx, first: "<first name>", company: "<company>", label: "<sketch>", demo: ctx.demo ? "<sketch link>" : null };
      templateKey = `${setName}|${n}|${signer}|${restaurant ? "restaurant" : "default"}`;
      templatePreview = `${greeting("<first name>")}\n\n${tpl(generic)}\n\n${signer}`;
      if (!(st?.draft && st.basis === basis)) {
        draft = `${greeting(first)}\n\n${tpl(ctx)}\n\n${signer}`;
        source = "template";
        if (step > set.length) notes.push(`Ran out of new wording at step ${set.length}; reusing the last one`);
      }
    }
    if (st?.draft && st.basis === basis) ((draft = st.draft), (source = "saved"));
    // A note stays until they write again.
    const noteLive = Boolean(st?.note) && !(st?.note_at && lastIn.at > st.note_at);
    const theirWords = real.slice(-3).map((t) => newPart(t.body));
    const flags = draft ? lint(draft, signer, theirWords) : [];
    if (via === "gmail" && to && isOwnEmail(to)) flags.push("Reply would go to one of our own addresses");
    if (via === "instantly" && to && isOwnEmail(to)) flags.push("Reply would go to one of our own addresses");
    if (via === "instantly" && to && !isOwnEmail(to) && !emails.includes(to.toLowerCase())) flags.push(`Reply would go to ${to}, who is not ${first} (someone else answered in this thread)`);

    // Held (skip today / snooze), unless they wrote since.
    const heldUntil = [st?.skip_until, st?.snooze_until].filter(Boolean).sort().pop() as string | undefined;
    const heldFresh = heldUntil && heldUntil > day && !(st?.held_at && lastIn.at > st.held_at);
    if (heldFresh && !opts.includeHeld) {
      held.push({ id: p.id, name: p.full_name, until: heldUntil!, kind: st?.snooze_until === heldUntil ? "snooze" : "skip", reason: st?.hold_reason ?? null, at: st?.held_at ?? null });
      continue;
    }

    // Due today?
    // early: Ishaan asked for these now (by id, or the "include coming up" view), so not-due items stay in.
    if (dueOn && dueOn > day && !opts.early) {
      notDue.push({ id: p.id, name: p.full_name, lane, due_on: dueOn });
      continue;
    }

    const canSend = (via === "instantly" && !!replyTo && !!mailbox) || (via === "gmail" && !!gmailRef && !!to);
    // Ready by default: any template or saved draft that can go is ticked, unless it's a question for Ishaan.
    const checked = st?.checked != null && st.basis === basis ? Boolean(st.checked) : source !== "empty" && canSend && !flags.length && !(noteLive && st?.needs_you);
    const shown = past.filter((t) => t.channel !== "meeting" && !(t.dir === "in" && t.data.auto) && newPart(t.body).length >= 2).slice(-3);
    items.push({
      id: p.id,
      name: p.full_name.replace(/^[^\p{L}]+/u, ""),
      first,
      company,
      email: p.email,
      lane,
      lane_label: LANES[lane].label,
      step,
      max_steps: maxSteps,
      touches,
      days_since_out: lastOut ? daysBetween(etDate(lastOut.at), day) : null,
      days_since_in: daysBetween(etDate(lastIn.at), day),
      due_on: dueOn,
      campaign,
      restaurant,
      last_in_at: lastIn.at,
      last_out_at: lastOut?.at ?? null,
      via,
      can_send: canSend,
      mailbox,
      subject,
      cc,
      to,
      signer,
      reply_to: via === "gmail" ? gmailRef : (replyTo?.ref?.slice("instantly:".length) ?? null),
      gmail_link: gmailLink,
      linkedin: p.linkedin ? `https://www.linkedin.com/in/${p.linkedin}` : null,
      demo: ctx.demo,
      calendar: lane === "waiting" ? null : ctx.cal,
      draft,
      draft_source: source,
      draft_by: source === "saved" ? (st?.draft_by ?? null) : null,
      checked: canSend && checked && !flags.length,
      flags,
      notes,
      note: noteLive ? st!.note : null,
      needs_you: noteLive && Boolean(st!.needs_you),
      template_key: source === "template" ? templateKey : null,
      template_preview: source === "template" ? templatePreview : null,
      thread: shown.map((t) => ({
        at: t.at,
        who: t.dir === "in" ? "them" : "us",
        name: t.dir === "in" ? first : t.channel === "gmail" ? "Ishaan" : signerFor(db, t.data.mailbox ?? null),
        channel: t.channel,
        subject: t.subject,
        text: newPart(t.body, t.subject).slice(0, 1500),
      })),
    });
  }

  const order: Record<LaneId, number> = { waiting: 0, hot: 1, event: 2, later: 3 };
  items.sort((a, b) => Number(b.needs_you) - Number(a.needs_you) || order[a.lane] - order[b.lane] || (a.lane === "waiting" ? (a.days_since_in ?? 0) - (b.days_since_in ?? 0) : (b.days_since_out ?? 0) - (a.days_since_out ?? 0)));
  const counts = { waiting: 0, hot: 0, event: 0, later: 0 } as Record<LaneId, number>;
  for (const i of items) counts[i.lane]++;
  return { day, items, counts, excluded, held, notDue };
}

// --- State changes (shared by the page and MCP) ------------------------------------
function upsertState(db: DatabaseSync, id: number, set: Record<string, string | number | null>) {
  countCache = null;
  const cols = Object.keys(set);
  db.prepare(
    `insert into ready_state (person_id, ${cols.join(", ")}, updated_at) values (?, ${cols.map(() => "?").join(", ")}, ?)
     on conflict (person_id) do update set ${cols.map((c) => `${c} = excluded.${c}`).join(", ")}, updated_at = excluded.updated_at`,
  ).run(id, ...cols.map((c) => set[c]), now());
}

const basisOf = (db: DatabaseSync, id: number) => {
  const t = db.prepare("select id, at from touches where person_id = ? and at <= ? order by at desc, id desc limit 1").get(id, new Date().toISOString()) as { id: number; at: string } | undefined;
  return t ? `${t.at}#${t.id}` : "";
};

export function saveDraft(db: DatabaseSync, id: number, text: string, by: string, cc?: string[]) {
  if (!db.prepare("select 1 from people where id = ?").get(id)) throw new Error(`No person ${id}`);
  const clean = text.replace(/\r/g, "").trim();
  upsertState(db, id, { draft: clean || null, draft_by: clean ? by : null, draft_at: now(), basis: basisOf(db, id), ...(cc ? { cc_extra: cc.join(",") || null } : {}) });
  return { id, saved: Boolean(clean) };
}

export function setChecked(db: DatabaseSync, id: number, on: boolean) {
  upsertState(db, id, { checked: on ? 1 : 0, basis: basisOf(db, id) });
}

export function skip(db: DatabaseSync, id: number, reason?: string | null) {
  upsertState(db, id, { skip_until: addDays(today(), 1), held_at: now(), hold_reason: reason?.trim() || null });
  return { id, until: addDays(today(), 1) };
}

export function snooze(db: DatabaseSync, id: number, days = 7, reason?: string | null) {
  const until = addDays(today(), days);
  upsertState(db, id, { snooze_until: until, held_at: now(), hold_reason: reason?.trim() || null });
  return { id, until };
}

export function unhold(db: DatabaseSync, id: number) {
  upsertState(db, id, { skip_until: null, snooze_until: null, held_at: null, hold_reason: null });
}

// A note on a person's card ("Approve Sergei on Luma first"). needs_you puts it in the
// "Needs you" group at the top. An empty note clears it; a new message from them clears it too.
export function setNote(db: DatabaseSync, id: number, note: string, needsYou = false, by = "Claude") {
  if (!db.prepare("select 1 from people where id = ?").get(id)) throw new Error(`No person ${id}`);
  const clean = note.trim();
  upsertState(db, id, { note: clean || null, needs_you: clean && needsYou ? 1 : 0, note_at: now(), note_by: clean ? by : null });
  return { id, note: clean || null, needs_you: Boolean(clean && needsYou) };
}

// "Prepared by Claude at 7:42": the morning run stamps it after writing drafts.
export function markPrepared(db: DatabaseSync, by = "Claude") {
  const v = JSON.stringify({ at: now(), by });
  db.prepare("insert into app_state (key, value) values ('ready_prepared', ?) on conflict (key) do update set value = excluded.value").run(v);
  return JSON.parse(v) as { at: string; by: string };
}

export function preparedInfo(db: DatabaseSync) {
  const r = db.prepare("select value from app_state where key = 'ready_prepared'").get() as { value: string } | undefined;
  if (!r) return null;
  const v = JSON.parse(r.value) as { at: string; by: string };
  return { ...v, today: etDate(v.at) === today() };
}

// Everything the header needs, and what the phone ping says.
export function readySummary(q: ReturnType<typeof buildQueue>, db: DatabaseSync) {
  const day = q.day;
  return {
    day,
    total: q.items.length,
    counts: q.counts,
    ticked: q.items.filter((i) => i.checked).length,
    needs_you: q.items.filter((i) => i.needs_you).length,
    prepared: preparedInfo(db),
    held_today: q.held.filter((h) => h.at && etDate(h.at) === day),
  };
}


// --- Sending ------------------------------------------------------------------------
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const bodyHtml = (text: string) =>
  text
    .split(/\n{2,}/)
    .map((p) => `<div>${esc(p).replace(/(https?:\/\/[^\s<]+[^\s<.,)])/g, '<a href="$1">$1</a>').replace(/\n/g, "<br />")}</div>`)
    .join("<div><br /></div>");

export type SendResult = { id: number; name: string; status: "sent" | "blocked" | "failed" | "skipped"; detail: string };

// Sends each item through the Instantly reply API, in the thread they last wrote in.
// texts: what's on screen right now (edits not yet saved); otherwise the queue's draft.
// Scheduled sends: Ishaan approves a draft and picks a time; the scheduler sends it then.
// If anything new lands in the thread before that time (they write, or we send), it is cancelled.
export function scheduleSend(db: DatabaseSync, id: number, at: string | null, by: string) {
  if (!db.prepare("select 1 from people where id = ?").get(id)) throw new Error(`No person ${id}`);
  if (at && Number.isNaN(Date.parse(at))) throw new Error(`Bad time: ${at}`);
  upsertState(db, id, at ? { send_at: new Date(at).toISOString(), send_by: by, send_basis: basisOf(db, id) } : { send_at: null, send_by: null, send_basis: null });
  return { id, send_at: at ? new Date(at).toISOString() : null };
}

export function scheduledSends(db: DatabaseSync) {
  return db.prepare("select r.person_id as id, p.full_name as name, r.send_at, r.send_by from ready_state r join people p on p.id = r.person_id where r.send_at is not null order by r.send_at").all() as { id: number; name: string; send_at: string; send_by: string }[];
}

export async function sendScheduled(db: DatabaseSync, log: (s: string) => void) {
  const due = db.prepare("select person_id, send_by, send_basis from ready_state where send_at is not null and send_at <= ?").all(new Date().toISOString()) as { person_id: number; send_by: string | null; send_basis: string | null }[];
  for (const d of due) {
    // Clear first, so a crash or a slow send can never send it twice.
    upsertState(db, d.person_id, { send_at: null, send_by: null, send_basis: null });
    if (d.send_basis !== basisOf(db, d.person_id)) { log(`scheduled send for ${d.person_id} cancelled: the thread changed since it was scheduled`); continue; }
    const r = await sendReady(db, { ids: [d.person_id] }, {}, `Scheduled (${d.send_by ?? "Ishaan"})`);
    for (const x of r) log(`scheduled send ${x.name}: ${x.status}${x.detail ? ` (${x.detail})` : ""}`);
  }
}

export async function sendReady(
  db: DatabaseSync,
  target: { ids?: number[]; checked?: boolean },
  texts: Record<string, string> = {},
  by = "Ishaan",
  post: (body: unknown) => Promise<any> = defaultPost,
): Promise<SendResult[]> {
  const { items } = buildQueue(db, target.ids?.length ? { ids: target.ids, early: true } : {});
  const pick = target.ids?.length ? items.filter((i) => target.ids!.includes(i.id)) : items.filter((i) => i.checked);
  const out: SendResult[] = [];
  for (const id of target.ids ?? []) if (!items.some((i) => i.id === id)) out.push({ id, name: String(id), status: "skipped", detail: "Not in today's queue (not due, held, excluded or unknown id)" });
  for (const it of pick) {
    const text = (texts[String(it.id)] ?? it.draft).replace(/\r/g, "").trim();
    const flags = lint(text, it.signer, it.thread.filter((m) => m.who === "them").map((m) => m.text));
    const recent = db.prepare("select at from ready_sends where person_id = ? and status = 'sent' and at > ?").get(it.id, new Date(Date.now() - 12 * 3600_000).toISOString()) as { at: string } | undefined;
    const block = (detail: string) => out.push({ id: it.id, name: it.name, status: "blocked", detail });
    if (recent) { block(`Already sent at ${recent.at}`); continue; }
    if (!it.can_send) { block(it.via === "gmail" ? "Gmail thread in an inbox that is not connected: copy it" : it.via === "linkedin" ? "LinkedIn: copy it" : "No Instantly thread to reply in"); continue; }
    if (flags.length) { block(`Fix first: ${flags.join("; ")}`); continue; }
    if (it.via === "gmail") {
      if (!it.reply_to || !it.mailbox || !it.to || isOwnEmail(it.to)) { block("Missing their email to reply to"); continue; }
      const logG = (status: string, extra: Record<string, string | null> = {}) =>
        db.prepare(
          `insert into ready_sends (person_id, at, lane, step, via, mailbox, subject, cc, to_addr, body, status, error, email_id, by) values (?, ?, ?, ?, 'gmail', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(it.id, now(), it.lane, it.step, it.mailbox, it.subject, it.cc.join(",") || null, it.to, text, status, extra.error ?? null, extra.email_id ?? null, by);
      try {
        const r = await sendGmailReply(db, { mailbox: it.mailbox, ref: it.reply_to, to: it.to, cc: it.cc, subject: it.subject, text, html: bodyHtml(text) });
        logG("sent", { email_id: r.id });
        addTouch(db, it.id, { at: new Date().toISOString(), channel: "gmail", dir: "out", subject: it.subject, body: text, ref: `gmail:${it.mailbox}:${r.id}`, data: { mailbox: it.mailbox, thread: r.threadId, from: it.mailbox, via: "ready", lane: it.lane, step: it.step } });
        upsertState(db, it.id, { draft: null, draft_by: null, checked: null, basis: null });
        out.push({ id: it.id, name: it.name, status: "sent", detail: `Sent from Gmail ${it.mailbox} to ${it.to}` });
      } catch (e) {
        logG("failed", { error: String(e instanceof Error ? e.message : e).slice(0, 300) });
        out.push({ id: it.id, name: it.name, status: "failed", detail: String(e instanceof Error ? e.message : e).slice(0, 300) });
      }
      continue;
    }
    if (!it.reply_to || !it.mailbox || !it.to || isOwnEmail(it.to)) { block("Missing their email to reply to"); continue; }
    const log = (status: string, extra: Record<string, string | null> = {}) =>
      db.prepare(
        `insert into ready_sends (person_id, at, lane, step, via, mailbox, subject, cc, to_addr, body, status, error, email_id, by) values (?, ?, ?, ?, 'instantly', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(it.id, now(), it.lane, it.step, it.mailbox, it.subject, it.cc.join(",") || null, it.to, text, status, extra.error ?? null, extra.email_id ?? null, by);
    try {
      const j = await post({
        reply_to_uuid: it.reply_to,
        eaccount: it.mailbox,
        subject: it.subject,
        ...(it.cc.length ? { cc_address_email_list: it.cc.join(",") } : {}),
        body: { text, html: bodyHtml(text) },
      });
      const sentTo = String(j?.to_address_email_list ?? "").toLowerCase();
      // Instantly answers with the email it created; it must be addressed to them.
      const wrong = sentTo && (sentTo.split(/[,\s]+/).some((a: string) => a && isOwnEmail(a)) || !sentTo.includes(it.to.toLowerCase()));
      log(wrong ? "sent-check" : "sent", { email_id: j?.id ?? null, error: wrong ? `Instantly says it went to ${sentTo}` : null });
      addTouch(db, it.id, {
        at: new Date().toISOString(),
        channel: "email",
        dir: "out",
        subject: it.subject,
        body: text,
        ref: `instantly:${j?.id ?? `ready-${it.id}-${Date.now()}`}`,
        data: { mailbox: it.mailbox, kind: "manual", via: "ready", lane: it.lane, step: it.step },
      });
      upsertState(db, it.id, { draft: null, draft_by: null, checked: null, basis: null });
      out.push({ id: it.id, name: it.name, status: "sent", detail: wrong ? `CHECK: Instantly lists ${sentTo} as the recipient` : `Sent from ${it.mailbox} to ${sentTo || it.to}` });
    } catch (e) {
      log("failed", { error: String(e instanceof Error ? e.message : e).slice(0, 300) });
      out.push({ id: it.id, name: it.name, status: "failed", detail: String(e instanceof Error ? e.message : e).slice(0, 300) });
    }
  }
  return out;
}

async function defaultPost(body: unknown) {
  const { api } = await import("./instantly.ts");
  return api("/emails/reply", { method: "POST", body });
}

export function recentSends(db: DatabaseSync, limit = 50) {
  return (db.prepare("select s.*, p.full_name from ready_sends s left join people p on p.id = s.person_id order by s.at desc limit ?").all(limit) as Record<string, any>[]).map((r) => ({ ...r }));
}

// For the sidebar: today's count, recomputed at most once a minute.
let countCache: { at: number; n: number } | null = null;
export function readyCount(db: DatabaseSync) {
  if (countCache && Date.now() - countCache.at < 60_000) return countCache.n;
  const n = buildQueue(db).items.length;
  countCache = { at: Date.now(), n };
  return n;
}
export const invalidateReadyCount = () => void (countCache = null);
