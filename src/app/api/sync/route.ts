import { getDb } from "@/lib/db";
import { viewer } from "@/lib/auth";
import { loadSharedEnv } from "@/lib/env";
import { syncInstantly } from "@/lib/instantly";
import { syncGmail } from "@/lib/gmail";
import { classifyPending, fixOwnInbound } from "@/lib/classify";

export const maxDuration = 800;

// The one button that pulls Instantly and moves statuses forward.
export async function POST() {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  loadSharedEnv();
  try {
    const r = await syncInstantly(getDb());
    const g = await syncGmail(getDb());
    fixOwnInbound(getDb());
    await classifyPending(getDb());
    return Response.json({ ok: true, ...r, gmail: g.touches });
  } catch (e) {
    return Response.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
