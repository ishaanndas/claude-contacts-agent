import { getDb } from "@/lib/db";
import { viewer } from "@/lib/auth";
import { loadSharedEnv } from "@/lib/env";
import { draftReply } from "@/lib/draft";

export const maxDuration = 120;

// Returns a draft for the panel's reply box. Nothing is sent from here.
export async function POST(req: Request, ctx: RouteContext<"/api/people/[id]/draft">) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  loadSharedEnv();
  const b = await req.json().catch(() => ({}));
  try {
    const text = await draftReply(getDb(), Number((await ctx.params).id), { channel: String(b.channel || "instantly"), instruction: b.instruction || undefined, current: b.current || undefined });
    return Response.json({ ok: true, text });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
