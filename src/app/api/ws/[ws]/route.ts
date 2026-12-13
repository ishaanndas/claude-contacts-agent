import { viewer } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { isWorkspace, setItemStatus, touchWsPerson, upsertWsItem, upsertWsPerson } from "@/lib/workspace";

export const dynamic = "force-dynamic";

// Item and person edits from the workspace pages. Nothing here sends anything.
export async function POST(req: Request, ctx: { params: Promise<{ ws: string }> }) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  const { ws } = await ctx.params;
  if (!isWorkspace(ws)) return Response.json({ ok: false, error: "unknown workspace" }, { status: 404 });
  const b = await req.json();
  const db = getDb();
  try {
    switch (b.action) {
      case "status":
        setItemStatus(db, ws, b.ids, b.status, b.days);
        break;
      case "save":
        return Response.json({ ok: true, ...upsertWsItem(db, ws, b.item, { reopen: true }) });
      case "touch":
        touchWsPerson(db, ws, b.key, b.at ?? new Date().toISOString(), b.what);
        break;
      case "person":
        upsertWsPerson(db, ws, b.person);
        break;
      default:
        return Response.json({ ok: false, error: "unknown action" }, { status: 400 });
    }
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 400 });
  }
}
