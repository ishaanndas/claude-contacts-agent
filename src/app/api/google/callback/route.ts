import { after } from "next/server";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db";
import { viewer } from "@/lib/auth";
import { exchangeCode, syncGmail } from "@/lib/gmail";

export async function GET(req: Request) {
  if (!(await viewer())) return new Response("Not allowed", { status: 403 });
  const url = new URL(req.url);
  const state = (await cookies()).get("g_state")?.value;
  const back = (msg: string) => Response.redirect(`${process.env.APP_URL || url.origin}/settings?gmail=${encodeURIComponent(msg)}`, 302);
  if (url.searchParams.get("error")) return back(url.searchParams.get("error")!);
  if (!state || state !== url.searchParams.get("state")) return back("Sign-in expired, try again");
  try {
    const email = await exchangeCode(getDb(), url.searchParams.get("code") || "", url.origin);
    // First backfill runs after the redirect so the page loads right away.
    after(() => syncGmail(getDb()).catch(() => {}));
    return back(`Connected ${email}`);
  } catch (e) {
    return back(String(e));
  }
}
