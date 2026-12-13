import { getDb } from "@/lib/db";
import { viewer } from "@/lib/auth";
import { loadSharedEnv } from "@/lib/env";
import { enrichResults, loadMore } from "@/lib/apollo";

// Enrich picked results. Reached only from the Confirm button, which states the credit cost.
export async function POST(req: Request, ctx: RouteContext<"/api/searches/[id]">) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  loadSharedEnv();
  const b = await req.json().catch(() => ({}));
  if (b.more) {
    try {
      return Response.json({ ok: true, ...(await loadMore(getDb(), Number((await ctx.params).id))) });
    } catch (e) {
      return Response.json({ ok: false, error: String(e) }, { status: 500 });
    }
  }
  const idxs: number[] = Array.isArray(b.enrich) ? b.enrich.map(Number) : [];
  if (!idxs.length) return Response.json({ ok: false, error: "nothing picked" }, { status: 400 });
  try {
    const r = await enrichResults(getDb(), Number((await ctx.params).id), idxs);
    return Response.json({ ok: true, ...r });
  } catch (e) {
    return Response.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
