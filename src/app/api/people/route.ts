import { getDb, now, transaction } from "@/lib/db";
import { mergePeople, normEmail, setStatus } from "@/lib/people";
import { setTag } from "@/lib/tags";
import { STATUSES, WHO, type Status } from "@/lib/constants";
import { viewer } from "@/lib/auth";

// One endpoint for every edit from the list: status, note, star, who, client.
export async function PATCH(req: Request) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  const b = await req.json().catch(() => null);
  const ids: number[] = Array.isArray(b?.ids) ? b.ids.map(Number).filter(Number.isFinite) : [];
  if (!ids.length) return Response.json({ ok: false, error: "no ids" }, { status: 400 });
  const db = getDb();
  if (typeof b.tag === "string" && b.tag.trim()) {
    setTag(db, ids, b.tag.trim().toLowerCase().replace(/\s+/g, "-"), b.on !== false);
    return Response.json({ ok: true });
  }
  // Link another address to this person; if it already belongs to another record, merge them.
  if (b.add_email && ids.length === 1) {
    const email = normEmail(b.add_email);
    if (!email) return Response.json({ ok: false, error: "That doesn't look like an email address" }, { status: 400 });
    const owner = db.prepare("select person_id from identities where kind = 'email' and value = ?").get(email) as { person_id: number } | undefined;
    transaction(db, () => {
      if (owner && owner.person_id !== ids[0]) mergePeople(db, ids[0], owner.person_id);
      else db.prepare("insert or ignore into identities (kind, value, person_id) values ('email', ?, ?)").run(email, ids[0]);
      // Mail to and from this address gets picked up on the next Gmail pass.
      db.prepare("update mail_accounts set synced_at = null").run();
    });
    return Response.json({ ok: true, merged: Boolean(owner && owner.person_id !== ids[0]) });
  }
  transaction(db, () => {
    if (b.status && STATUSES.some((s) => s.id === b.status)) setStatus(db, ids, b.status as Status);
    const sets: [string, unknown][] = [];
    if ("note" in b) sets.push(["note", typeof b.note === "string" && b.note.trim() ? b.note : null]);
    if ("starred" in b) sets.push(["starred", b.starred ? 1 : 0]);
    if ("who" in b) sets.push(["who", WHO.includes(b.who) ? b.who : null]);
    if ("client_id" in b) sets.push(["client_id", b.client_id ? Number(b.client_id) : null]);
    if ("client_role" in b) sets.push(["client_role", b.client_role || null]);
    if (sets.length) {
      const st = db.prepare(`update people set ${sets.map(([k]) => `${k} = ?`).join(", ")}, updated_at = ? where id = ?`);
      for (const id of ids) st.run(...(sets.map(([, v]) => v) as any[]), now(), id);
    }
  });
  return Response.json({ ok: true });
}

// Add a person by hand (clients section, or from chat).
export async function POST(req: Request) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  const b = await req.json().catch(() => null);
  const { upsertPerson } = await import("@/lib/people");
  const db = getDb();
  const id = upsertPerson(db, {
    full_name: b?.name, email: b?.email, linkedin: b?.linkedin, company: b?.company, title: b?.title,
    ids: b?.email || b?.linkedin ? [] : [{ kind: "manual", value: `${b?.name}:${Date.now()}` }],
  });
  if (id && b?.client_id) db.prepare("update people set client_id = ?, client_role = ? where id = ?").run(Number(b.client_id), b.role || null, id);
  return Response.json({ ok: Boolean(id), id });
}
