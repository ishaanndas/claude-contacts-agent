import { getDb } from "./db.ts";
import { loadSharedEnv } from "./env.ts";
import { syncInstantly, syncRecent } from "./instantly.ts";
import { removeDuplicateCopies, syncGmail } from "./gmail.ts";
import { classifyPending, fixOwnInbound } from "./classify.ts";
import { autoTag } from "./tags.ts";
import { maybeSendDigest } from "./digest.ts";
import { sendScheduled } from "./ready.ts";
import { autoInvite } from "./auto-invite.ts";
import { inviteReminders } from "./invite-reminders.ts";
import { eventReplies } from "./event-replies.ts";
import { backfillPhotos } from "./photos.ts";

// Keeps the hub current without anyone pressing Sync:
//   every 10 minutes: new Instantly email and Gmail
//   every 2 hours:    full Instantly pass (campaigns, mailboxes, every lead)
//   once a day, 8am:  the follow-up list emailed to Ishaan (digest.ts)
//   each tick:        drafts Ishaan scheduled for a time (ready.ts scheduleSend)
//   each tick:        plain yeses to the Dec 14 invite get the link on their own (auto-invite.ts)
//   each tick:        every other reply in a Dec 14 thread: short replies sent, unsubscribes blocked, the rest drafted for Ishaan (event-replies.ts)
//   each tick:        up to 120 profile photos from Luma or Gravatar (photos.ts)
//   once a day, 10am: people who got the Dec 14 link but aren't on the Luma list yet get a reminder (invite-reminders.ts)
const QUICK_MS = 10 * 60_000;
const FULL_MS = 2 * 60 * 60_000;
let running = false;
let lastFull = 0;

async function tick() {
  if (running) return;
  running = true;
  const db = getDb();
  const log = (s: string) => console.log(`[sync] ${s}`);
  try {
    // Before the Gmail sync, which can use up the per-minute Gmail quota.
    await sendScheduled(db, log).catch((e) => log(`scheduled sends failed: ${e}`));
    await maybeSendDigest(db, log).catch((e) => log(`digest failed: ${e}`));
    if (Date.now() - lastFull > FULL_MS) {
      const r = await syncInstantly(db);
      lastFull = Date.now();
      log(`full: ${r.leads} leads, ${r.replies} replies, ${r.statusChanges} statuses`);
    } else {
      const r = await syncRecent(db);
      log(`quick: ${r.replies} replies`);
    }
    const g = await syncGmail(db);
    if (g.accounts) log(`gmail: ${g.touches} messages`);
    const dups = removeDuplicateCopies(db);
    if (dups) log(`removed ${dups} duplicate copies`);
    const own = fixOwnInbound(db);
    if (own) log(`own replies fixed for ${own} people`);
    const c = await classifyPending(db, log);
    if (c.labelled) log(`labelled ${c.labelled} replies`);
    if (process.env.AUTO_INVITE !== "off") {
      const a = await autoInvite(db, log).catch((e) => (log(`auto invite failed: ${e}`), { sent: 0 }));
      if (a.sent) log(`auto invite: ${a.sent} sent`);
    }
    if (process.env.EVENT_REPLIES !== "off") {
      const er = await eventReplies(db, log).catch((e) => (log(`event replies failed: ${e}`), { sent: 0 }));
      if (er.sent) log(`event replies: ${er.sent} sent`);
    }
    if (process.env.INVITE_REMINDERS !== "off") {
      const rm = await inviteReminders(db, log).catch((e) => (log(`invite reminders failed: ${e}`), { sent: 0 }));
      if (rm.sent) log(`invite reminders: ${rm.sent} sent`);
    }
    if (process.env.PHOTO_BACKFILL !== "off") await backfillPhotos(db, 120, log).catch((e) => log(`photos failed: ${e}`));
    const t = autoTag(db);
    log(`tags: ${t}`);
  } catch (e) {
    log(`failed: ${e}`);
  } finally {
    running = false;
  }
}

export function startScheduler() {
  loadSharedEnv();
  // First full pass a few minutes after boot, so a deploy comes up fast.
  lastFull = Date.now() - FULL_MS + 5 * 60_000;
  setTimeout(tick, 30_000);
  setInterval(tick, QUICK_MS).unref?.();
  console.log("[sync] scheduler on");
}
