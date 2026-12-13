import { getDb } from "@/lib/db";
import { viewer } from "@/lib/auth";
import { loadSharedEnv } from "@/lib/env";
import { findSimilar, peopleSearch, saveSearch, type SearchParams } from "@/lib/apollo";

// Free people search. Either "more like this person" or explicit filters.
export async function POST(req: Request) {
  const v = await viewer();
  if (!v) return Response.json({ ok: false }, { status: 403 });
  loadSharedEnv();
  const b = await req.json().catch(() => ({}));
  const db = getDb();
  try {
    if (b.similarTo) {
      const p = db.prepare("select full_name, title, location, company from people where id = ?").get(Number(b.similarTo)) as
        | { full_name: string; title: string | null; location: string | null; company: string | null }
        | undefined;
      if (!p) return Response.json({ ok: false, error: "person not found" }, { status: 404 });
      const r = await findSimilar(p, b.keywords);
      const title = `Like ${p.full_name}${r.params.titles?.length ? ` · ${r.params.titles[0]}` : ""} (${r.label})`;
      const id = saveSearch(db, title, "apollo", { ...r.params, total: r.total, widened: r.label }, r.people, v.name);
      return Response.json({ ok: true, searchId: id, total: r.total, count: r.people.length });
    }
    const params: SearchParams = b.params || {};
    const r = await peopleSearch(params);
    const id = saveSearch(db, b.title || "Apollo search", "apollo", { ...params, total: r.total }, r.people, v.name);
    return Response.json({ ok: true, searchId: id, total: r.total, count: r.people.length });
  } catch (e) {
    return Response.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
