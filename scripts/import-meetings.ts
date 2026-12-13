// Files call recaps (a JSON array of meeting_upsert payloads) into the local DB.
// node --experimental-strip-types scripts/import-meetings.ts <techbrig|client> <file.json>
import { readFileSync } from "node:fs";
import { getDb } from "../src/lib/db.ts";
import { isActionWorkspace, upsertMeeting, type MeetingInput } from "../src/lib/meetings.ts";

const [ws, file] = process.argv.slice(2);
if (!ws || !file || !isActionWorkspace(ws)) throw new Error("usage: import-meetings.ts <techbrig|client> <file.json>");
const calls = JSON.parse(readFileSync(file, "utf8")) as MeetingInput[];
const db = getDb();
let created = 0, added = 0;
for (const c of calls) {
  const r = upsertMeeting(db, ws, c);
  created += r.created ? 1 : 0;
  added += r.added;
}
console.log({ ws, calls: calls.length, created, actions_added: added });
