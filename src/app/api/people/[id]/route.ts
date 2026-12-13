import { getDb } from "@/lib/db";
import { personDetail } from "@/lib/queries";
import { viewer } from "@/lib/auth";
import { loadSharedEnv } from "@/lib/env";

export async function GET(req: Request, ctx: RouteContext<"/api/people/[id]">) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  const id = Number((await ctx.params).id);
  if (new URL(req.url).searchParams.get("pull")) {
    const { resolvePhoto } = await import("@/lib/photos");
    await resolvePhoto(getDb(), id).catch(() => null);
    const d = personDetail(id);
    if (d?.person.email && d.memberships.some((m) => m.kind === "campaign")) {
      loadSharedEnv();
      const { pullPersonEmails } = await import("@/lib/instantly");
      await pullPersonEmails(getDb(), id, d.ids.filter((i) => i.kind === "email").map((i) => i.value)).catch(() => 0);
    }
  }
  const d = personDetail(id);
  if (!d) return Response.json({ ok: false }, { status: 404 });
  const { replyRoute } = await import("@/lib/instantly");
  const gmail = (getDb().prepare("select email from mail_accounts").all() as { email: string }[]).map((a) => a.email);
  return Response.json({ ...d, route: { instantly: replyRoute(getDb(), id), gmail } });
}
