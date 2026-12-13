// Prints today's Ready to send queue from a database (default: the local one).
// DATA_DIR=/path/to/copy node --experimental-strip-types scripts/ready-check.ts [--drafts] [--excluded]
import { getDb } from "../src/lib/db.ts";
import { buildQueue } from "../src/lib/ready.ts";

const db = getDb();
const q = buildQueue(db, { day: process.env.READY_TODAY });
console.log(`Day ${q.day}  counts ${JSON.stringify(q.counts)}  held ${q.held.length}  not due ${q.notDue.length}  excluded ${q.excluded.length}`);
for (const i of q.items) {
  console.log(`\n#${i.id} ${i.name} (${i.company ?? "-"}) | ${i.lane} step ${i.step ?? "-"}/${i.max_steps ?? "-"} touches ${i.touches} | out ${i.days_since_out}d in ${i.days_since_in}d | ${i.via} ${i.mailbox ?? ""} -> ${i.to ?? ""} cc ${i.cc.join(",") || "-"} | ${i.signer} | ${i.campaign ?? ""} | checked ${i.checked}`);
  console.log(`   subject: ${i.subject}`);
  if (i.flags.length) console.log(`   FLAGS: ${i.flags.join("; ")}`);
  if (i.notes.length) console.log(`   notes: ${i.notes.join("; ")}`);
  if (process.argv.includes("--drafts") && i.draft) console.log(i.draft.split("\n").map((l) => "   | " + l).join("\n"));
}
if (process.argv.includes("--excluded")) {
  console.log("\nNOT DUE"); for (const n of q.notDue) console.log(`  ${n.name} ${n.lane} due ${n.due_on}`);
  console.log("\nEXCLUDED"); for (const e of q.excluded) console.log(`  ${e.name} (${e.company ?? "-"}): ${e.reason}`);
}
