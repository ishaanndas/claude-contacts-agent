// Runs once when the server starts. Auto-sync only on the deployed app.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "production" || process.env.AUTO_SYNC === "0") return;
  const { startScheduler } = await import("./lib/scheduler.ts");
  startScheduler();
}
