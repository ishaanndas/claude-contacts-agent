import { getDb } from "@/lib/db";
import { viewer } from "@/lib/auth";
import { loadSharedEnv } from "@/lib/env";
import { toHtml } from "@/lib/text";

// Sends or saves exactly the text Ishaan wrote or approved in the panel.
//   instantly: replies in the person's latest Instantly thread
//   gmail:     saves a Gmail draft (never sends)
export async function POST(req: Request, ctx: RouteContext<"/api/people/[id]/reply">) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  loadSharedEnv();
  const id = Number((await ctx.params).id);
  const b = await req.json().catch(() => ({}));
  const text = String(b.text || "").trim();
  if (!text) return Response.json({ ok: false, error: "Write something first" }, { status: 400 });
  const db = getDb();
  try {
    if (b.channel === "instantly") {
      const { sendInstantlyReply } = await import("@/lib/instantly");
      const r = await sendInstantlyReply(db, id, text, toHtml(text));
      return Response.json({ ok: true, message: `Sent from ${r.mailbox}` });
    }
    if (b.channel === "gmail") {
      const p = db.prepare("select email from people where id = ?").get(id) as { email: string | null } | undefined;
      if (!p?.email) return Response.json({ ok: false, error: "No email address for this person" }, { status: 400 });
      const { createDraft } = await import("@/lib/gmail");
      const r = await createDraft(db, id, p.email, text, b.subject || undefined);
      return Response.json({ ok: true, message: `Saved as a draft in ${r.mailbox}` });
    }
    return Response.json({ ok: false, error: "Unknown channel" }, { status: 400 });
  } catch (e) {
    return Response.json({ ok: false, error: String(e instanceof Error ? e.message : e) }, { status: 500 });
  }
}
