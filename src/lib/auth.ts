import "server-only";

// Clerk turns on when its keys are set (Railway). Local dev without keys runs open,
// the same way Network Ledger does locally.
// LOCAL_OPEN=1 (npm run dev:open) skips sign-in on this machine only; never set on Railway.
export const authEnabled = Boolean(process.env.CLERK_SECRET_KEY && process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) && !(process.env.LOCAL_OPEN === "1" && process.env.NODE_ENV !== "production");

const allowed = () =>
  (process.env.ALLOWED_EMAILS || "ishaan@techbrig.co").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

export type Viewer = { name: string; email: string | null };

// Returns who is looking, or null when signed in with an email that is not on the list.
export async function viewer(): Promise<Viewer | null> {
  if (!authEnabled) return { name: "Ishaan", email: null };
  const { currentUser } = await import("@clerk/nextjs/server");
  const u = await currentUser();
  if (!u) return null;
  const emails = u.emailAddresses.map((e) => e.emailAddress.toLowerCase());
  if (!emails.some((e) => allowed().includes(e))) return null;
  return { name: u.firstName || emails[0], email: emails[0] };
}

export async function requireViewer(): Promise<Viewer> {
  const v = await viewer();
  if (!v) throw new Response("Not allowed", { status: 403 });
  return v;
}
