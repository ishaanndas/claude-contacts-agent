import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.ts";
import { loadOwnAddresses } from "./instantly.ts";
import { addTouch, autoStatus, isOwnEmail, isSystemEmail, normEmail, recomputeLast } from "./people.ts";
import { decodeEntities, htmlToText } from "./text.ts";

// Read-only Gmail. Each connected inbox adds its messages to the timeline of
// people already in the hub; it never creates people from mail.
// readonly for the timeline; compose so replies can be saved as Gmail drafts, and Ready items in Gmail threads sent.
export const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/calendar.readonly",
];
const BACKFILL_DAYS = 120;
const BODY_MAX = 20000;

export const redirectUri = (origin: string) => `${process.env.APP_URL || origin}/api/google/callback`;

export function authUrl(origin: string, state: string, hint?: string) {
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri(origin),
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
    ...(hint ? { login_hint: hint } : {}),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenRequest(body: Record<string, string>) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!, ...body }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`Google token: ${j.error_description || j.error || r.status}`);
  return j as { access_token: string; refresh_token?: string; expires_in: number; id_token?: string };
}

export async function exchangeCode(db: DatabaseSync, code: string, origin: string) {
  const t = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: redirectUri(origin) });
  const claims = JSON.parse(Buffer.from((t.id_token || "..").split(".")[1] || "", "base64url").toString() || "{}");
  const email = normEmail(claims.email);
  if (!email || !t.refresh_token) throw new Error("Google did not return an email and refresh token");
  db.prepare(
    `insert into mail_accounts (email, refresh_token, access_token, expires_at) values (?, ?, ?, ?)
     on conflict (email) do update set refresh_token = excluded.refresh_token, access_token = excluded.access_token, expires_at = excluded.expires_at, last_error = null`,
  ).run(email, t.refresh_token, t.access_token, Date.now() + t.expires_in * 1000);
  return email;
}

export async function accessToken(db: DatabaseSync, a: { email: string; refresh_token: string; access_token: string | null; expires_at: number | null }) {
  if (a.access_token && (a.expires_at ?? 0) > Date.now() + 60_000) return a.access_token;
  const t = await tokenRequest({ refresh_token: a.refresh_token, grant_type: "refresh_token" });
  db.prepare("update mail_accounts set access_token = ?, expires_at = ? where email = ?").run(t.access_token, Date.now() + t.expires_in * 1000, a.email);
  return t.access_token;
}

// "Jane Doe <jane@example.com>, x@y.com" -> [{ email, name }]
const named = (v?: string) =>
  String(v || "")
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((part) => {
      const m = part.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>/);
      return m ? { email: m[2].trim().toLowerCase(), name: m[1].trim() } : { email: part.trim().toLowerCase(), name: "" };
    })
    .filter((x) => x.email.includes("@"));

let newlyLinked = 0;

// A new address for someone we're already talking to: the display name matches exactly
// one person with recent activity. Links the address to them; otherwise nothing.
export function linkByName(db: DatabaseSync, email: string, name: string | null | undefined) {
  const n = (name || "").replace(/\s*\(.*?\)\s*/g, " ").trim();
  if (!n || !/\S+\s+\S+/.test(n) || isOwnEmail(email) || isSystemEmail(email)) return null;
  const hits = db
    .prepare(
      `select p.id from people p where lower(p.full_name) = lower(?)
         and exists (select 1 from touches t where t.person_id = p.id and t.at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-120 days'))`,
    )
    .all(n) as { id: number }[];
  if (hits.length !== 1) return null;
  const r = db.prepare("insert or ignore into identities (kind, value, person_id) values ('email', ?, ?)").run(email, hits[0].id);
  if (Number(r.changes)) newlyLinked++;
  return { person_id: hits[0].id };
}

const normSubject = (s?: string | null) => (s || "").replace(/^((re|fwd?|aw)\s*:\s*)+/i, "").trim().toLowerCase();

// The same message often arrives twice: once through Instantly and once in Gmail
// (Ishaan is cc'd). Same person, direction and subject within 3 minutes is one message.
function isDuplicate(db: DatabaseSync, personId: number, dir: string, subject: string | null, at: string, mid: string | null) {
  if (mid && db.prepare("select 1 from touches where person_id = ? and json_extract(data,'$.mid') = ?").get(personId, mid)) return true;
  const t = Date.parse(at);
  const near = db
    .prepare(`select subject from touches where person_id = ? and dir = ? and channel in ('email','gmail') and at between ? and ?`)
    .all(personId, dir, new Date(t - 180_000).toISOString(), new Date(t + 180_000).toISOString()) as { subject: string | null }[];
  return near.some((x) => normSubject(x.subject) === normSubject(subject));
}

export function removeDuplicateCopies(db: DatabaseSync) {
  const dupes = db
    .prepare(
      `select g.id from touches g where g.channel = 'gmail' and exists (
         select 1 from touches e where e.person_id = g.person_id and e.channel = 'email' and e.dir = g.dir
           and abs(julianday(e.at) - julianday(g.at)) * 86400 <= 180)`,
    )
    .all() as { id: number }[];
  const check = db.prepare("select g.subject gs, (select e.subject from touches e where e.person_id = g.person_id and e.channel = 'email' and e.dir = g.dir and abs(julianday(e.at) - julianday(g.at)) * 86400 <= 180 limit 1) es from touches g where g.id = ?");
  let n = 0;
  for (const d of dupes) {
    const r = check.get(d.id) as { gs: string | null; es: string | null };
    if (normSubject(r.gs) === normSubject(r.es)) (db.prepare("delete from touches where id = ?").run(d.id), n++);
  }
  return n;
}

const addrs = (v?: string) => [...String(v || "").matchAll(/[\w.+'-]+@[\w-]+(?:\.[\w-]+)+/g)].map((m) => m[0].toLowerCase());

export async function syncGmail(db: DatabaseSync, log: (s: string) => void = () => {}) {
  loadOwnAddresses(db);
  // One-time full re-read after name linking and duplicate checks were added.
  if (!db.prepare("select 1 from app_state where key = 'gmail_rescan_v3'").get()) {
    db.prepare("update mail_accounts set synced_at = null").run();
    db.prepare("insert into app_state (key, value) values ('gmail_rescan_v3', ?)").run(now());
  }
  const accounts = db.prepare("select * from mail_accounts").all() as any[];
  newlyLinked = 0;
  let touches = 0;
  for (const a of accounts) {
    try {
      const token = await accessToken(db, a);
      // Gmail allows about 250 quota units per second per user (a message read costs 5):
      // stay well under it, and wait out "quota exceeded" instead of failing.
      const g = async (path: string) => {
        for (let i = 0; i < 6; i++) {
          const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { headers: { Authorization: `Bearer ${token}` } });
          if (r.ok) return r.json();
          const text = await r.text();
          const limited = r.status === 429 || (r.status === 403 && /quota|rate ?limit/i.test(text));
          if (!limited && r.status < 500) throw new Error(`Gmail ${r.status} ${text.slice(0, 160)}`);
          await new Promise((s) => setTimeout(s, limited ? 30_000 * (i + 1) : 2000 * (i + 1)));
        }
        throw new Error("Gmail gave up");
      };
      const since = a.synced_at ? new Date(new Date(a.synced_at).getTime() - 86400_000) : new Date(Date.now() - BACKFILL_DAYS * 86400_000);
      // -in:drafts: a draft has its own message id that Gmail deletes once it is sent, so a touch filed under it
      // can never be replied to (Dec 2: a guest's pre-call note failed with "Could not find the Gmail thread").
      const q = `after:${Math.floor(since.getTime() / 1000)} -in:chats -in:drafts -category:promotions -category:social`;
      const ids: string[] = [];
      let pt: string | undefined;
      do {
        const j = await g(`messages?maxResults=500&q=${encodeURIComponent(q)}${pt ? `&pageToken=${pt}` : ""}`);
        ids.push(...(j.messages || []).map((m: { id: string }) => m.id));
        pt = j.nextPageToken;
      } while (pt && ids.length < 20000);
      log(`${a.email}: ${ids.length} messages since ${since.toISOString().slice(0, 10)}`);

      const known = db.prepare("select 1 from touches where ref = ?");
      const bookings: { id: string; at: string; subject: string; text: string }[] = [];
      const todo = ids.filter((id) => !known.get(`gmail:${a.email}:${id}`));
      const find = db.prepare("select person_id from identities where kind = 'email' and value = ?");
      for (let i = 0; i < todo.length; i += 10) {
        const batch = await Promise.all(
          todo.slice(i, i + 10).map((id) => g(`messages/${id}?format=full`).catch(() => null)),
        );
        await new Promise((s) => setTimeout(s, 400));
        if (i % 1000 === 0) log(`${a.email}: ${i} of ${todo.length} read`);
        db.exec("begin immediate");
        try {
          for (const m of batch) {
            if (!m || (m.labelIds || []).includes("DRAFT")) continue;
            const h = Object.fromEntries((m.payload?.headers || []).map((x: { name: string; value: string }) => [x.name.toLowerCase(), x.value]));
            const from = addrs(h.from)[0];
            const out = from === a.email || isOwnEmail(from);
            const people = (out ? [...named(h.to), ...named(h.cc)] : named(h.from)).filter((x) => x.email && !isOwnEmail(x.email) && x.email !== a.email);
            const others = people.map((x) => x.email);
            const mid = (h["message-id"] || "").trim() || null;
            const at = new Date(Number(m.internalDate)).toISOString();
            const text = (messageText(m.payload) || decodeEntities(m.snippet || "")).slice(0, BODY_MAX) || null;
            const rcpt = named(h.to).length + named(h.cc).length;
            const seen = new Set<number>();
            // Calendly / cal.com confirmations come from the service; the invitee is in the text.
            if (/@([\w-]+\.)*(calendly\.com|cal\.com)$/i.test(from || "")) bookings.push({ id: m.id, at, subject: h.subject || "Call booked", text: text || "" });
            for (const { email: e, name } of people) {
              const r = (find.get(e) as { person_id: number } | undefined) ?? linkByName(db, e, name);
              if (!r || seen.has(r.person_id)) continue;
              seen.add(r.person_id);
              if (isDuplicate(db, r.person_id, out ? "out" : "in", h.subject || null, at, mid)) continue;
              const fresh = addTouch(db, r.person_id, {
                at, channel: "gmail", dir: out ? "out" : "in", subject: h.subject || null, body: text,
                ref: seen.size === 1 ? `gmail:${a.email}:${m.id}` : `gmail:${a.email}:${m.id}:${r.person_id}`,
                data: { mailbox: a.email, thread: m.threadId, mid, from: from ?? null, rcpt, full: 1 },
              });
              if (fresh) {
                touches++;
                if (!out) autoStatus(db, r.person_id, "replied", at);
              }
            }
          }
          db.exec("commit");
        } catch (e) {
          db.exec("rollback");
          throw e;
        }
      }
      for (const b of bookings) {
        const text = b.text;
        const emails = [...new Set(addrs(text))].filter((e) => !isOwnEmail(e) && !isSystemEmail(e) && !/calendly|cal\.com|noreply|no-reply/i.test(e));
        const invitee = b.subject.match(/with (.+?)(?: \(|: | at |$)/i)?.[1] ?? null;
        for (const e of emails) {
          const r = (find.get(e) as { person_id: number } | undefined) ?? linkByName(db, e, invitee);
          if (!r) continue;
          addTouch(db, r.person_id, { at: b.at, channel: "meeting", dir: "out", subject: b.subject, body: text.slice(0, 1500), ref: `booking:${b.id}:${r.person_id}`, data: { kind: "booking", mailbox: a.email } });
          autoStatus(db, r.person_id, "meeting", b.at);
          touches++;
        }
      }
      await backfillBodies(db, a.email, g, log);
      dropSystemIdentities(db, log);
      touches += await syncCalendar(db, a.email, token, log);
      db.prepare("update mail_accounts set synced_at = ?, last_error = null where email = ?").run(now(), a.email);
    } catch (e) {
      db.prepare("update mail_accounts set last_error = ? where email = ?").run(String(e).slice(0, 300), a.email);
      log(`${a.email}: ${e}`);
    }
  }
  // Messages read before an address was linked were skipped; read the window again next pass.
  if (newlyLinked) db.prepare("update mail_accounts set synced_at = null").run();
  return { accounts: accounts.length, touches };
}

// Saves a draft in the person's existing Gmail thread when there is one, else a new draft.
export async function createDraft(db: DatabaseSync, personId: number, to: string, text: string, subject?: string) {
  const last = db
    .prepare(
      `select ref, subject, data from touches where person_id = ? and channel = 'gmail' order by at desc limit 1`,
    )
    .get(personId) as { ref: string; subject: string | null; data: string } | undefined;
  const data = last ? JSON.parse(last.data || "{}") : {};
  const acct = (db.prepare("select * from mail_accounts where email = coalesce(?, email) order by created_at limit 1").get(data.mailbox ?? null) ??
    db.prepare("select * from mail_accounts order by created_at limit 1").get()) as any;
  if (!acct) throw new Error("Connect Gmail first (Connections page)");
  const token = await accessToken(db, acct);
  const headers: string[] = [];
  let threadId: string | undefined;
  if (last && data.mailbox === acct.email) {
    threadId = data.thread;
    const msgId = last.ref.split(":")[2];
    const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${msgId}?format=metadata&metadataHeaders=Message-ID`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.ok) {
      const mid = ((await r.json()).payload?.headers || []).find((h: { name: string }) => h.name.toLowerCase() === "message-id")?.value;
      if (mid) headers.push(`In-Reply-To: ${mid}`, `References: ${mid}`);
    }
  }
  const subj = subject || (last?.subject ? (/^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`) : "Hello");
  const mime = [`To: ${to}`, `Subject: ${subj}`, ...headers, "Content-Type: text/plain; charset=UTF-8", "", text].join("\r\n");
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ message: { raw: Buffer.from(mime).toString("base64url"), ...(threadId ? { threadId } : {}) } }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || `Gmail ${r.status}`);
  return { mailbox: acct.email, draftId: j.id as string };
}

// Sends a new email (its own thread) from a connected inbox: event guest notes (lib/event-notes.ts).
export async function sendGmailNew(db: DatabaseSync, m: { mailbox: string; to: string; cc?: string[]; subject: string; text: string; html: string; inReplyTo?: string | null }) {
  const acct = db.prepare("select * from mail_accounts where email = ?").get(m.mailbox) as any;
  if (!acct) throw new Error(`${m.mailbox} is not connected`);
  const token = await accessToken(db, acct);
  const b = "note" + Date.now();
  const mime = [
    `To: ${m.to}`,
    ...(m.cc?.length ? [`Cc: ${m.cc.join(", ")}`] : []),
    `Subject: =?UTF-8?B?${Buffer.from(m.subject).toString("base64")}?=`,
    // Their Message-ID: their mail app files this in the same conversation (a thread that lives in another mailbox).
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`] : []),
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${b}"`,
    "",
    `--${b}`, "Content-Type: text/plain; charset=UTF-8", "", m.text,
    `--${b}`, "Content-Type: text/html; charset=UTF-8", "", m.html,
    `--${b}--`,
  ].join("\r\n");
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw: Buffer.from(mime).toString("base64url") }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || `Gmail ${r.status}`);
  return { id: j.id as string, threadId: j.threadId as string };
}

// Sends a reply in an existing Gmail thread from a connected inbox (the Ready queue's Gmail items).
// ref is the touch we reply under: gmail:<mailbox>:<message id>[:person].
export async function sendGmailReply(
  db: DatabaseSync,
  m: { mailbox: string; ref: string; to: string; cc: string[]; subject: string | null; text: string; html: string },
) {
  const acct = db.prepare("select * from mail_accounts where email = ?").get(m.mailbox) as any;
  if (!acct) throw new Error(`${m.mailbox} is not connected`);
  const token = await accessToken(db, acct);
  const g = (path: string) => fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
  let msg = await g(`messages/${m.ref.split(":")[2]}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References`);
  if (!msg.threadId) {
    // The message we filed is gone (a draft that was since sent, or a deleted copy): reply under the
    // latest real message of the same thread instead.
    const t = db.prepare("select json_extract(data, '$.thread') as thread from touches where ref = ?").get(m.ref) as { thread: string | null } | undefined;
    const th = t?.thread ? await g(`threads/${t.thread}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References`) : null;
    const live = (th?.messages || []).filter((x: { labelIds?: string[] }) => !(x.labelIds || []).includes("DRAFT"));
    if (!live.length) throw new Error("Could not find the Gmail thread");
    msg = live[live.length - 1];
  }
  const hdr = (n: string) => (msg.payload?.headers || []).find((h: { name: string }) => h.name.toLowerCase() === n)?.value as string | undefined;
  const mid = hdr("message-id");
  const refs = [hdr("references"), mid].filter(Boolean).join(" ");
  const subj = m.subject || "Re:";
  const b = "ready" + Date.now();
  const mime = [
    `To: ${m.to}`,
    ...(m.cc.length ? [`Cc: ${m.cc.join(", ")}`] : []),
    `Subject: =?UTF-8?B?${Buffer.from(subj).toString("base64")}?=`,
    ...(mid ? [`In-Reply-To: ${mid}`, `References: ${refs}`] : []),
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${b}"`,
    "",
    `--${b}`, "Content-Type: text/plain; charset=UTF-8", "", m.text,
    `--${b}`, "Content-Type: text/html; charset=UTF-8", "", m.html,
    `--${b}--`,
  ].join("\r\n");
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw: Buffer.from(mime).toString("base64url"), threadId: msg.threadId }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || `Gmail ${r.status}`);
  return { id: j.id as string, threadId: j.threadId as string };
}

// The readable body of a Gmail message: the HTML part converted to text when there is
// one (it keeps paragraphs; Gmail's plain part is hard-wrapped), else the plain part.
export function messageText(payload: any): string {
  let html: string | null = null;
  let plain: string | null = null;
  const walk = (part: any) => {
    if (!part) return;
    const type = String(part.mimeType || "").toLowerCase();
    const attachment = part.filename || /attachment/i.test(header(part, "content-disposition"));
    if (part.body?.data && !attachment && (type === "text/html" || type === "text/plain")) {
      const charset = header(part, "content-type").match(/charset="?([\w-]+)/i)?.[1] || "utf-8";
      const raw = decode(Buffer.from(part.body.data, "base64url"), charset);
      if (type === "text/html") html ??= raw;
      else plain ??= raw;
    }
    for (const p of part.parts || []) walk(p);
  };
  walk(payload);
  const fromHtml = htmlToText(html);
  return (fromHtml || plain || "").replace(/\r/g, "").trim();
}

const header = (part: any, name: string) => String((part.headers || []).find((h: { name: string }) => h.name.toLowerCase() === name)?.value || "");

function decode(buf: Buffer, charset: string) {
  try {
    return new TextDecoder(charset.toLowerCase()).decode(buf);
  } catch {
    return buf.toString("utf8");
  }
}

// Messages synced before full bodies were kept have only Gmail's 200-character snippet.
// Fetch each once and store the whole body (and the recipient count).
async function backfillBodies(db: DatabaseSync, mailbox: string, g: (path: string) => Promise<any>, log: (s: string) => void, limit = 3000) {
  const rows = db
    .prepare(`select id, ref from touches where channel = 'gmail' and ref like ? and coalesce(json_extract(data, '$.full'), 0) = 0 order by at desc limit ?`)
    .all(`gmail:${mailbox}:%`, limit) as { id: number; ref: string }[];
  if (!rows.length) return 0;
  const byMsg = new Map<string, number[]>();
  for (const r of rows) {
    const id = r.ref.split(":")[2];
    byMsg.set(id, [...(byMsg.get(id) || []), r.id]);
  }
  const ids = [...byMsg.keys()];
  const set = db.prepare(`update touches set body = coalesce(?, body), data = json_set(coalesce(data, '{}'), '$.full', 1, '$.rcpt', ?) where id = ?`);
  let n = 0;
  for (let i = 0; i < ids.length; i += 10) {
    const batch = await Promise.all(ids.slice(i, i + 10).map((id) => g(`messages/${id}?format=full`).then((m) => ({ id, m, gone: false }), (e) => ({ id, m: null, gone: /Gmail 404/.test(String(e)) }))));
    await new Promise((s) => setTimeout(s, 400));
    db.exec("begin immediate");
    try {
      for (const { id, m, gone } of batch) {
        if (!m && !gone) continue; // try again next pass
        const h = m ? Object.fromEntries((m.payload?.headers || []).map((x: { name: string; value: string }) => [x.name.toLowerCase(), x.value])) : {};
        const text = m ? (messageText(m.payload) || decodeEntities(m.snippet || "")).slice(0, BODY_MAX) || null : null;
        const rcpt = m ? named(h.to).length + named(h.cc).length : null;
        for (const tid of byMsg.get(id)!) set.run(text, rcpt, tid);
        if (text) n++;
      }
      db.exec("commit");
    } catch (e) {
      db.exec("rollback");
      throw e;
    }
  }
  log(`${mailbox}: full bodies for ${n} of ${ids.length} messages`);
  return n;
}

// One-time repair: system addresses (Luma's calendar sender and the like) that were linked
// to a person, and every calendar entry that came in through them. Real calls come back
// on the next calendar pass through the person's own address.
export function dropSystemIdentities(db: DatabaseSync, log: (s: string) => void = () => {}) {
  const KEY = "fix:system-identities-v1";
  if (db.prepare("select 1 from app_state where key = ?").get(KEY)) return 0;
  const bad = (db.prepare("select value, person_id from identities where kind = 'email'").all() as { value: string; person_id: number }[]).filter((r) => isSystemEmail(r.value));
  const people = [...new Set(bad.map((b) => b.person_id))];
  db.exec("begin immediate");
  try {
    for (const b of bad) db.prepare("delete from identities where kind = 'email' and value = ?").run(b.value);
    for (const pid of people) {
      db.prepare("delete from touches where person_id = ? and channel = 'meeting' and ref like 'gcal:%'").run(pid);
      db.prepare("update people set email = (select value from identities where person_id = ? and kind = 'email' limit 1) where id = ? and email in (" + bad.filter((b) => b.person_id === pid).map(() => "?").join(",") + ")").run(pid, pid, ...bad.filter((b) => b.person_id === pid).map((b) => b.value));
      recomputeLast(db, pid);
    }
    db.prepare("insert into app_state (key, value) values (?, ?)").run(KEY, new Date().toISOString());
    db.exec("commit");
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
  if (bad.length) log(`removed ${bad.length} system addresses from ${people.length} people`);
  return bad.length;
}

// Calls and meetings: every calendar event (past 180 days, next 90) with a contact
// as a guest. Calendly and cal.com bookings land on the calendar too.
export async function syncCalendar(db: DatabaseSync, account: string, token: string, log: (s: string) => void = () => {}) {
  const find = db.prepare("select person_id from identities where kind = 'email' and value = ?");
  const min = new Date(Date.now() - 180 * 86400_000).toISOString();
  const max = new Date(Date.now() + 90 * 86400_000).toISOString();
  let pt: string | undefined;
  let n = 0;
  do {
    const r = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=2500&timeMin=${encodeURIComponent(min)}&timeMax=${encodeURIComponent(max)}${pt ? `&pageToken=${pt}` : ""}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!r.ok) {
      log(`calendar ${account}: ${r.status}`);
      break;
    }
    const j = await r.json();
    for (const ev of j.items || []) {
      if (ev.status === "cancelled") continue;
      const start = ev.start?.dateTime || (ev.start?.date ? `${ev.start.date}T12:00:00.000Z` : null);
      if (!start) continue;
      const guests = [...(ev.attendees || []).filter((g: any) => !g.resource && !g.self), ev.organizer && !ev.organizer.self ? ev.organizer : null]
        .filter(Boolean)
        .map((g: any) => ({ email: normEmail(g.email), name: g.displayName as string | undefined }))
        .filter((g): g is { email: string; name: string | undefined } => !!g.email && !isOwnEmail(g.email) && !isSystemEmail(g.email));
      const seenGuests = new Set<string>();
      for (const { email: e, name } of guests) {
        if (seenGuests.has(e)) continue;
        seenGuests.add(e);
        const hit = (find.get(e) as { person_id: number } | undefined) ?? linkByName(db, e, name ?? (ev.summary?.match(/and (.+?) \(/)?.[1] || null));
        if (!hit) continue;
        const when = new Date(start).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
        const desc = ev.description ? htmlToText(ev.description).slice(0, 600) : "";
        const fresh = addTouch(db, hit.person_id, {
          at: new Date(start).toISOString(),
          channel: "meeting",
          dir: "out",
          subject: ev.summary || "Meeting",
          body: [`${when} ET`, ev.hangoutLink ? `Meet: ${ev.hangoutLink}` : "", desc].filter(Boolean).join("\n"),
          ref: `gcal:${ev.id}:${hit.person_id}`,
          data: { kind: "meeting", mailbox: account, start, end: ev.end?.dateTime ?? null, link: ev.htmlLink ?? null },
        });
        if (fresh) n++;
        autoStatus(db, hit.person_id, "meeting", ev.created || start);
      }
    }
    pt = j.nextPageToken;
  } while (pt);
  return n;
}
