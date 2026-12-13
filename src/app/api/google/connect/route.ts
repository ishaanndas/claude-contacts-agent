import { randomBytes } from "node:crypto";
import { viewer } from "@/lib/auth";
import { authUrl } from "@/lib/gmail";

export async function GET(req: Request) {
  if (!(await viewer())) return new Response("Not allowed", { status: 403 });
  const url = new URL(req.url);
  const state = randomBytes(16).toString("hex");
  const res = Response.redirect(authUrl(url.origin, state, url.searchParams.get("hint") || undefined), 302);
  const out = new Response(null, { status: 302, headers: res.headers });
  out.headers.append("set-cookie", `g_state=${state}; Path=/api/google; Max-Age=600; HttpOnly; SameSite=Lax${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
  return out;
}
