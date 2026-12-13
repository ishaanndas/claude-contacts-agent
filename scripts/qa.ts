// Data checks for the hub. Each check prints a count and a few examples.
//   node scripts/qa.ts [path/to/hub.db]
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(process.argv[2] || "data/hub.db", { readOnly: true });
const own = new Set((db.prepare("select email from mailboxes").all() as { email: string }[]).map((r) => r.email));
const ownDomains = new Set([...own].map((e) => e.split("@")[1]).concat("techbrig.co"));
const isOwn = (e: string) => own.has(e) || ownDomains.has(e.split("@")[1]) || ["second-inbox@example.com", "personal@example.com"].includes(e);
const name = (id: number) => (db.prepare("select full_name, email from people where id = ?").get(id) as any) ?? {};
let problems = 0;

function check(title: string, rows: unknown[], show: (r: any) => string, severe = true) {
  const flag = rows.length ? (severe ? "FAIL" : "LOOK") : "ok  ";
  if (rows.length && severe) problems++;
  console.log(`\n[${flag}] ${title}: ${rows.length}`);
  for (const r of rows.slice(0, 8)) console.log("   - " + show(r));
}

// 1. Ishaan's own addresses must never be a contact's identity.
const ids = db.prepare("select value, person_id from identities where kind = 'email'").all() as { value: string; person_id: number }[];
check("Own addresses stored as a contact's email", ids.filter((i) => isOwn(i.value)), (r) => `${r.value} -> ${name(r.person_id).full_name}`);

// 2. People holding several email addresses (a merge gone wrong looks like this).
const many = db
  .prepare("select person_id, count(*) n, group_concat(value, ', ') v from identities where kind = 'email' group by person_id having n > 2 order by n desc")
  .all() as any[];
check("People with more than 2 email addresses", many, (r) => `${name(r.person_id).full_name} (${r.n}): ${r.v}`, false);

// 3. Addresses on one person spanning unrelated domains (personal mail domains excluded).
const free = /@(gmail|yahoo|aol|hotmail|outlook|icloud|me|comcast|protonmail|live|msn)\./i;
const spread = (db.prepare("select person_id, group_concat(value, ' ') v from identities where kind = 'email' group by person_id having count(*) > 1").all() as any[]).filter((r) => {
  const doms = new Set(r.v.split(" ").filter((e: string) => !free.test(e)).map((e: string) => e.split("@")[1].split(".").slice(-2).join(".")));
  return doms.size > 1;
});
check("People whose work addresses span different companies", spread, (r) => `${name(r.person_id).full_name}: ${r.v}`, false);

// 4. Instantly emails filed under someone other than the lead they belong to.
const touches = db.prepare("select id, person_id, dir, subject, data from touches where ref like 'instantly:%' and data like '%\"lead\"%'").all() as any[];
const idsOf = new Map<number, Set<string>>();
for (const i of ids) idsOf.set(i.person_id, (idsOf.get(i.person_id) ?? new Set()).add(i.value));
const misfiled = touches.filter((t) => {
  const d = JSON.parse(t.data);
  return d.lead && !idsOf.get(t.person_id)?.has(d.lead);
});
check("Emails filed under a person who is not the thread's lead", misfiled, (t) => `#${t.id} on ${name(t.person_id).full_name} but lead is ${JSON.parse(t.data).lead}: ${t.subject}`);

// 5. Replies from an address that is neither the person nor one of ours.
const strangers = touches.filter((t) => {
  if (t.dir !== "in") return false;
  const d = JSON.parse(t.data);
  return d.from && !isOwn(d.from) && !idsOf.get(t.person_id)?.has(d.from) && !d.auto;
});
check("Replies from someone not on the person's record (colleague or forward)", strangers, (t) => `${name(t.person_id).full_name} <- ${JSON.parse(t.data).from}: ${t.subject}`, false);

// 6. Role or system addresses saved as a person.
const role = ids.filter((i) => /^(info|hello|contact|support|noreply|no-reply|postmaster|mailer-daemon|admin|office|team|sales|inquiries)@/i.test(i.value) || /noreply|canned\.response|validate-mail/i.test(i.value));
check("Role or system addresses saved as a person's email", role, (r) => `${r.value} -> ${name(r.person_id).full_name}`, false);

// 7. One person in an unusual number of campaigns.
const camps = db.prepare("select person_id, count(*) n from memberships where kind = 'campaign' group by 1 having n > 3 order by 2 desc").all() as any[];
check("People in more than 3 campaigns", camps, (r) => `${name(r.person_id).full_name}: ${r.n}`, false);

// 8. Status says Replied but there is no real reply in the timeline.
const noReply = db
  .prepare(
    `select id, full_name, status_source from people where status in ('replied','interested','meeting')
       and not exists (select 1 from touches t where t.person_id = people.id and t.dir = 'in' and coalesce(json_extract(t.data,'$.auto'),0) = 0)`,
  )
  .all() as any[];
check("Replied or interested with no reply in the timeline", noReply, (r) => `${r.full_name} (${r.status_source ?? "auto"})`, false);

// 9. Messages dated in the future.
check("Messages dated in the future", db.prepare("select id, person_id, at from touches where channel != 'meeting' and at > strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day')").all(), (r) => `${name(r.person_id).full_name} at ${r.at}`);

// 10. Duplicate records: same name and company.
const dups = db
  .prepare(
    `select lower(full_name) n, lower(coalesce(company,'')) c, count(*) k, group_concat(id) ids from people
      where company is not null and full_name not like '%@%' group by 1, 2 having k > 1 order by k desc`,
  )
  .all() as any[];
check("Possible duplicate people (same name and company)", dups, (r) => `${r.n} @ ${r.c} x${r.k} (ids ${r.ids})`, false);

// 11. Placeholder names (from an email or slug).
check("People named after their email or slug", db.prepare("select full_name, email from people where full_name like '%@%' or (full_name = lower(full_name) and full_name not like '% %')").all(), (r) => `${r.full_name} (${r.email})`, false);

// 12. Waiting on you, with what they last said.
const waiting = db
  .prepare(
    `select p.id, p.full_name, p.last_in_at, (select subject from touches t where t.person_id = p.id and t.dir = 'in' order by at desc limit 1) s
       from people p where p.last_in_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-60 days') and p.last_in_at > coalesce(p.last_out_at,'') and p.status not in ('pass','unsubscribed','bounced')
      order by p.last_in_at desc`,
  )
  .all() as any[];
check("Waiting on you (review by eye)", waiting, (r) => `${r.full_name} · ${r.last_in_at.slice(0, 10)} · ${r.s ?? ""}`, false);

console.log(`\n${problems} failing checks`);
