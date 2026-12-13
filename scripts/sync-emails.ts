// Loads Instantly email history from the saved checkpoint (all of it on a fresh database).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb } from "../src/lib/db.ts";
import { syncRecent } from "../src/lib/instantly.ts";
import { dedupeByNameCompany } from "../src/lib/people.ts";
for (const line of readFileSync(join(process.cwd(), "..", ".env"), "utf8").split("\n")) {
  const m = line.match(/^(INSTANTLY_API_KEY)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}
const db = getDb();
const r = await syncRecent(db, (s) => console.log(s));
console.log(`emails: ${r.pages} pages, ${r.replies} replies, ${r.changes} status changes`);
console.log(`dedupe: ${dedupeByNameCompany(db)} merged`);
