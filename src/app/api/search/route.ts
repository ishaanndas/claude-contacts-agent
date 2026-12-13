import { getDb, plain } from "@/lib/db";
import { viewer } from "@/lib/auth";

// One query box for everything: people, campaigns, events, clients, searches.
export async function GET(req: Request) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  const q = (new URL(req.url).searchParams.get("q") || "").trim().toLowerCase();
  if (q.length < 2) return Response.json({ people: [], campaigns: [], events: [], clients: [], searches: [] });
  const db = getDb();
  const like = `%${q}%`;
  const starts = `${q}%`;
  const people = plain<{ id: number; full_name: string; title: string | null; company: string | null; email: string | null; status: string }>(
    db
      .prepare(
        `select id, full_name, title, company, email, status from people
          where lower(full_name) like ? or lower(coalesce(company,'')) like ? or lower(coalesce(email,'')) like ?
          order by (lower(full_name) like ?) desc, (last_in_at is not null) desc, coalesce(last_in_at, last_out_at, '') desc
          limit 8`,
      )
      .all(like, like, like, starts),
  );
  const campaigns = plain<{ id: string; name: string; leads: number; status: number }>(
    db.prepare("select id, name, leads, status from campaigns where lower(name) like ? order by status = 1 desc, leads desc limit 5").all(like),
  );
  const events = plain<{ id: string; name: string; date: string | null; guests: number }>(
    db.prepare("select id, name, date, guests from events where lower(name) like ? order by coalesce(date, '9999') desc limit 5").all(like),
  );
  const clients = plain<{ id: number; name: string; status: string }>(db.prepare("select id, name, status from clients where lower(name) like ? limit 5").all(like));
  const searches = plain<{ id: number; title: string; count: number }>(db.prepare("select id, title, count from searches where lower(title) like ? order by created_at desc limit 4").all(like));
  return Response.json({ people, campaigns, events, clients, searches });
}
