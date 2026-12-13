import { viewer } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { isActionWorkspace, setActionStatus } from "@/lib/meetings";

export const dynamic = "force-dynamic";

// Ticking action items off on the Action items pages.
export async function POST(req: Request, ctx: { params: Promise<{ ws: string }> }) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  const { ws } = await ctx.params;
  if (!isActionWorkspace(ws)) return Response.json({ ok: false, error: "unknown workspace" }, { status: 404 });
  const b = await req.json();
  if (!Array.isArray(b.ids) || !["open", "done", "dropped"].includes(b.status)) return Response.json({ ok: false, error: "ids and status required" }, { status: 400 });
  setActionStatus(getDb(), ws, b.ids.map(Number), b.status, b.note);
  return Response.json({ ok: true });
}
