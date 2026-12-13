// Ready to send: the one file to edit for follow-up lanes, cadence, demo links and wording.
// Nothing here sends anything. Sending only happens when Ishaan clicks Send on /ready
// or an MCP client calls send_ready.

export type LaneId = "waiting" | "hot" | "event" | "later";

// Which campaign names put a person in which lane (matched against the campaign of the
// thread they last replied in, then their other campaigns). Anything unmatched is left out.
export const HOT_CAMPAIGNS = [
  /Restaurant Groups/i,
  /PE & Holdco/i,
  /PE FOCUSED/i,
  /PE operators/i,
  /PE & Family Offices/i,
  /Founders .*AI R&D/i,
  /CPA .*Tax Prep/i,
  /Consultants .*(AI for your clients|Build Partner)/i,
  /Restaurant Consultants/i,
  /One-off/i,
  /Linktank/i,
  /Real Estate Funds/i,
];
export const EVENT_CAMPAIGNS = [/NYC AI Mixer/i, /Dec 2 Dinner/i, /Day-of note/i];

export const LANES = {
  // They wrote last. Never auto-drafted; Ishaan or Claude writes the reply.
  waiting: { label: "Waiting on you", windowDays: 120 },
  // Replied with interest to a direct offer, or has a bespoke demo.
  hot: { label: "Hot", everyDays: 2, maxTouches: 6, windowDays: 120 },
  // Replied to an event invite, then got a host or pitch note. Touches count from
  // EVENT.invitedSince (or their last reply, if later) and stop after the event.
  event: { label: "Event", everyDays: 4, maxTouches: 4, windowDays: 60 },
  // Hot people past the touch cap, or after a "last note" / "close the loop" message.
  later: { label: "Later (monthly)", everyDays: 30, maxTouches: 3, windowDays: 200 },
} as const;

// The event the event lane is inviting people to.
export const EVENT = {
  name: "the dinner on December 2",
  when: "Wednesday, December 2, at 8pm",
  where: "at an Indian restaurant in Tribeca",
  luma: "https://luma.com/ishaans-itx6",
  invitedSince: "2026-11-15", // the invite went out on this day
  until: "2026-11-29", // no event follow-ups on or after this day (Ishaan, Nov 29: the Dec 2 dinner is cancelled; was 2026-12-02)
};

export const CALENDAR = {
  restaurant: "https://cal.com/ishaan-das/restaurant-intro",
  default: "https://calendly.com/ishaandas/30min",
};
export const RESTAURANT_CC = ["partner@example.com"];
// Ishaan gets a copy of every reply and follow-up (not the event-lane dinner nudges).
export const OWNER_CC = ["ishaan@techbrig.co"];
export const RESTAURANT_CAMPAIGNS = [/Restaurant/i];

// Never email these, whatever lane they land in.
export const BLOCKED = ["do-not-email@example.com"];

// Sam's sending mailboxes (local part). Anything else signs as Ishaan.
export const SAM_MAILBOX = /^(sam|saml|samlee|plee)@/i;

const D = "https://www.techbrig.co/demos/";

// Bespoke demos. Anyone here is in the Hot lane, even if they came in through an event
// invite. Keyed by any of the person's email addresses. `label` names the sketch in
// "Just circling back on the <label> sketch"; `restaurant` uses the restaurant calendar
// and CCs my restaurant partner. People whose sent emails contain a techbrig.co/demos/ link are added
// automatically with the last link sent; an entry here wins.
export const DEMOS: Record<string, { url: string; label?: string; restaurant?: boolean; name?: string }> = {
  "owner@example-restaurant.com": { url: `${D}example-restaurant`, label: "Example Restaurant", restaurant: true, name: "Alex" },
  "partner@example-fund.com": { url: `${D}example-fund/plan`, label: "Example Fund" },
};

// Links that were sent but are not the person's own demo (shared examples).
export const NOT_OWN_DEMO = [/\/demos\/no-more\b/, /\/demos\/tax-autopilot\b/];

// ---------------------------------------------------------------------------------
// Wording. One template per step, so nobody gets the same note twice. Step 1 is the
// first follow-up after our answer to their reply. Templates return the body only;
// greeting and sign-off are added around it.
//   c.first, c.company (their own spelling), c.demo, c.label, c.cal, c.sam,
//   c.restaurant, c.luma, c.when, c.where
// Rules (checked by the linter before anything can send): no em or en dashes, "I" not
// "we" when Ishaan signs, never "nothing to sign", no "Fair/Good question".
// ---------------------------------------------------------------------------------
export type Ctx = {
  first: string;
  company: string | null;
  demo: string | null;
  label: string | null;
  cal: string;
  sam: boolean;
  restaurant: boolean;
  luma: string;
  when: string;
  where: string;
};

const walk = (c: Ctx) =>
  c.sam
    ? `If a quick 15-minute walkthrough with Ishaan would be useful, here's his calendar: ${c.cal}`
    : c.restaurant
      ? `If a quick 15-minute walkthrough with my restaurant partner and me would be useful, ${slotLc} Here's my calendar too: ${c.cal}`
      : `If a quick 15-minute walkthrough would be useful, here's my calendar: ${c.cal}`;
const co = (c: Ctx, fallback: string) => c.company || fallback;
// Restaurants (Ishaan, Nov 22): offer a standing window next to the calendar link.
const SLOT = "Would any day of the week between 9 and 11am Eastern work?";
const slot = (c: Ctx) => (c.restaurant ? `\n\n${SLOT}` : "");
const slotLc = SLOT.charAt(0).toLowerCase() + SLOT.slice(1);

export const HOT_DEMO: ((c: Ctx) => string)[] = [
  (c) => `Just circling back on the ${c.label} sketch: ${c.demo}\n\nNo pressure at all. ${walk(c)}`,
  (c) =>
    `Sharing the ${c.label} sketch again in case it got buried: ${c.demo}\n\nIt only takes a few minutes to click through, and ${c.sam ? "Ishaan is" : "I'm"} happy to answer any questions by email if that's easier.${c.restaurant ? `\n\nIf a quick walkthrough with my restaurant partner and me would help, ${slotLc} My calendar: ${c.cal}` : ""}`,
  (c) =>
    `One more thought on the ${c.label} sketch: the usual way to start is a free pilot on one piece of it, using ${c.company ? `${c.company}'s` : "your"} own data, so you can judge it on real numbers.\n\n${c.demo}\n\n${walk(c)}`,
  (c) =>
    `I don't want to crowd your inbox, so this is a short one. If the timing is off, just say so and ${c.sam ? "we'll" : "I'll"} check back in a few months.\n\nThe sketch: ${c.demo}\n${c.sam ? "Ishaan's" : "My"} calendar: ${c.cal}${slot(c)}`,
  (c) =>
    `Last note from me for now. The ${c.label} sketch stays up here if you want to come back to it: ${c.demo}\n\nIf a walkthrough ever becomes useful, ${c.sam ? "Ishaan's" : "my"} calendar is here: ${c.cal}${slot(c)}`,
];

export const HOT_PLAIN: ((c: Ctx) => string)[] = [
  (c) => `Just circling back on my note below.\n\nNo pressure at all. ${walk(c)}`,
  (c) =>
    `Bringing this back to the top of your inbox. If a short sketch of how this could work at ${co(c, "your company")} would help, reply and ${c.sam ? "we'll" : "I'll"} put one together.`,
  (c) =>
    `One more thought: the usual way to start is a free pilot on your own data, so you can judge it on real numbers before anything else.\n\n${walk(c)}`,
  (c) => `I don't want to crowd your inbox, so this is a short one. If the timing is off, just say so and ${c.sam ? "we'll" : "I'll"} check back in a few months.`,
  (c) => `Last note from me for now. If it becomes useful later, ${c.sam ? "Ishaan's" : "my"} calendar is here: ${c.cal}${slot(c)}`,
];

export const EVENT_STEPS: ((c: Ctx) => string)[] = [
  (c) =>
    `Circling back on the dinner: ${c.when}, ${c.where}. It's a small table of about ten founders, investors and people building in AI, with no talks and no pitches.\n\nDetails and RSVP: ${c.luma}\n\nIf the timing doesn't work, no worries at all.`,
  (c) =>
    `Quick reminder about the dinner on ${c.when}, ${c.where}. TechBrig is hosting${c.sam ? "" : " and I'll be there"}, and it's a relaxed evening with no agenda.\n\nThe invite is here if you'd like a seat: ${c.luma}`,
  (c) => `Last note from me on this one. If December 2 works, the RSVP is here: ${c.luma}\n\nIf not, ${c.sam ? "we'll" : "I'll"} make sure you hear about the next one.`,
];

export const LATER_STEPS: ((c: Ctx) => string)[] = [
  (c) =>
    `It's been a few weeks, so a quick check-in. If AI work is back on the list at ${co(c, "your end")}, ${c.sam ? "we're" : "I'm"} happy to pick things back up${c.demo ? `, and the sketch is still here: ${c.demo}` : "."}`,
  (c) => `Hope things are going well. Checking in once more in case the timing is better now. ${walk(c)}`,
  (c) => `A short one: if it ever makes sense to look at this again, just reply to this email and ${c.sam ? "we'll" : "I'll"} take it from there.`,
];

export const greeting = (first: string) => `Hi ${first},`;
