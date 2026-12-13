import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Locally the Instantly and Apollo keys live in SP_Claude/.env (shared by the
// outreach scripts). On Railway they are service variables.
export function loadSharedEnv() {
  const p = join(process.cwd(), "..", ".env");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^(INSTANTLY_API_KEY|APOLLO_API_KEY|ANTHROPIC_API_KEY)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}
