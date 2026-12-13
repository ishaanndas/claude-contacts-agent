import { getDb } from "@/lib/db";
import { viewer } from "@/lib/auth";

export async function POST(req: Request) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  if (!b.name?.trim()) return Response.json({ ok: false }, { status: 400 });
  getDb().prepare("insert into clients (name, website, note) values (?, ?, ?) on conflict (name) do nothing").run(b.name.trim(), b.website || null, b.note || null);
  return Response.json({ ok: true });
}

export async function PATCH(req: Request) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const db = getDb();
  for (const k of ["status", "note", "website", "name"] as const) if (k in b) db.prepare(`update clients set ${k} = ? where id = ?`).run(b[k] || null, Number(b.id));
  return Response.json({ ok: true });
}
