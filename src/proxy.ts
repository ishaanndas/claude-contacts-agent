import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";

const enabled = Boolean(process.env.CLERK_SECRET_KEY && process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) && !(process.env.LOCAL_OPEN === "1" && process.env.NODE_ENV !== "production");
// The MCP endpoint checks its own token so Claude can reach it without a browser session.
const isPublic = createRouteMatcher(["/sign-in(.*)", "/api/mcp(.*)"]);
const clerk = clerkMiddleware(async (auth, req) => {
  if (!isPublic(req)) await auth.protect();
});

export default function proxy(req: NextRequest, ev: NextFetchEvent) {
  return enabled ? clerk(req, ev) : NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)", "/(api|trpc)(.*)"],
};
