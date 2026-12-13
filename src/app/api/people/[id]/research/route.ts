import { getDb } from "@/lib/db";
import { viewer } from "@/lib/auth";
import { loadSharedEnv } from "@/lib/env";
import { autoLeft, getResearch, runResearch } from "@/lib/research";

export const maxDuration = 180;

const running = new Map<number, Promise<unknown>>();

export async function GET(_req: Request, ctx: RouteContext<"/api/people/[id]/research">) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  const id = Number((await ctx.params).id);
  const db = getDb();
  return Response.json({ ok: true, research: getResearch(db, id), autoLeft: autoLeft(db), running: running.has(id) });
}

// Runs (or re-runs) the research. trigger "auto" is what opening a panel sends; it stops
// at the daily cap and never repeats a person who already has research.
export async function POST(req: Request, ctx: RouteContext<"/api/people/[id]/research">) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  loadSharedEnv();
  const id = Number((await ctx.params).id);
  const b = await req.json().catch(() => ({}));
  const trigger = b.trigger === "auto" ? "auto" : "manual";
  const db = getDb();
  if (trigger === "auto" && (getResearch(db, id) || autoLeft(db) <= 0)) return Response.json({ ok: true, research: getResearch(db, id), skipped: true });
  try {
    const job = running.get(id) ?? runResearch(db, id, trigger).finally(() => running.delete(id));
    running.set(id, job);
    const research = await job;
    return Response.json({ ok: true, research });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
