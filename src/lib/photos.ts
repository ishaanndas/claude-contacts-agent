import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.ts";

// Profile photos. Two free sources:
//   Luma: every guest has a public profile with a photo, bio and social handles.
//   Gravatar: by email, for people who never came through Luma.
// A person is looked up once; photo_checked_at stops repeat lookups for 30 days.

export type LumaProfile = {
  avatar: string | null;
  bio: string | null;
  twitter: string | null;
  instagram: string | null;
  linkedin: string | null;
  website: string | null;
  attended: number | null;
  hosted: number | null;
};

export async function lumaProfile(lumaId: string): Promise<LumaProfile | null> {
  const r = await fetch(`https://api.lu.ma/user/profile?username=${encodeURIComponent(lumaId)}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!r?.ok) return null;
  const j = (await r.json().catch(() => null)) as Record<string, any> | null;
  const u = j?.user;
  if (!u) return null;
  const avatar = typeof u.avatar_url === "string" && !u.avatar_url.includes("avatars-default") ? u.avatar_url : null;
  return {
    avatar,
    bio: u.bio_short?.trim() || null,
    twitter: u.twitter_handle || null,
    instagram: u.instagram_handle || null,
    linkedin: u.linkedin_handle || null,
    website: u.website || null,
    attended: typeof j.event_attended_count === "number" ? j.event_attended_count : null,
    hosted: typeof j.event_hosted_count === "number" ? j.event_hosted_count : null,
  };
}

async function gravatar(email: string) {
  const h = createHash("md5").update(email.trim().toLowerCase()).digest("hex");
  const url = `https://www.gravatar.com/avatar/${h}?s=200&d=404`;
  const r = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(8_000) }).catch(() => null);
  return r?.ok ? url : null;
}

const STALE_MS = 30 * 864e5;

// Looks up one person's photo (and Luma profile) unless it was checked recently.
export async function resolvePhoto(db: DatabaseSync, personId: number, force = false) {
  const p = db.prepare("select photo_url, photo_checked_at, extra from people where id = ?").get(personId) as { photo_url: string | null; photo_checked_at: string | null; extra: string | null } | undefined;
  if (!p) return null;
  if (!force && p.photo_checked_at && Date.now() - Date.parse(p.photo_checked_at) < STALE_MS) return p.photo_url;
  const ids = db.prepare("select kind, value from identities where person_id = ? and kind in ('luma', 'email')").all(personId) as { kind: string; value: string }[];
  let photo: string | null = null;
  let luma: LumaProfile | null = null;
  for (const i of ids.filter((i) => i.kind === "luma")) {
    luma = await lumaProfile(i.value);
    if (luma?.avatar) {
      photo = luma.avatar;
      break;
    }
  }
  if (!photo) for (const i of ids.filter((i) => i.kind === "email").slice(0, 3)) if ((photo = await gravatar(i.value))) break;
  const extra = p.extra ? JSON.parse(p.extra) : {};
  if (luma) extra.luma = luma;
  db.prepare("update people set photo_url = coalesce(?, photo_url), photo_checked_at = ?, extra = ? where id = ?").run(photo, now(), Object.keys(extra).length ? JSON.stringify(extra) : p.extra, personId);
  return photo ?? p.photo_url;
}

// A slow background pass: people we have been in touch with first, then every Luma guest.
export async function backfillPhotos(db: DatabaseSync, limit = 120, log: (s: string) => void = () => {}) {
  const rows = db
    .prepare(
      `select p.id from people p
        where p.photo_checked_at is null
          and (exists (select 1 from identities i where i.person_id = p.id and i.kind = 'luma') or p.last_in_at is not null)
        order by p.last_in_at is null, p.last_in_at desc, p.id desc limit ?`,
    )
    .all(limit) as { id: number }[];
  let found = 0;
  for (const r of rows) {
    if (await resolvePhoto(db, r.id)) found++;
    await new Promise((s) => setTimeout(s, 250));
  }
  if (rows.length) log(`photos: ${found} found for ${rows.length} people`);
  return { checked: rows.length, found };
}
