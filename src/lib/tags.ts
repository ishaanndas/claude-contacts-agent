import type { DatabaseSync } from "node:sqlite";

// Industry tags. "auto" tags are rebuilt from each person's company name, email domain and campaigns on every sync
// (not titles: an in-house recruiter at a bank is not a recruiting firm);
// "manual" tags (set in the app or from Claude) and "removed" markers are never touched by the rebuild.
export const TAGS = [
  { id: "recruiting", label: "Recruiting & staffing" },
  { id: "private-equity", label: "Private equity" },
  { id: "venture", label: "Venture capital" },
  { id: "restaurants", label: "Restaurants" },
  { id: "consulting", label: "Consulting" },
  { id: "accounting", label: "Accounting" },
  { id: "real-estate", label: "Real estate" },
  { id: "law", label: "Law" },
] as const;
export type Tag = (typeof TAGS)[number]["id"];
export const tagLabel = (id: string) => TAGS.find((t) => t.id === id)?.label ?? id;

type Rule = { company?: RegExp; campaign?: RegExp; domain?: RegExp };
const RULES: Record<Tag, Rule> = {
  recruiting: {
    company: /recruit|staffing|executive search|\bsearch (partners|group|firm|associates)\b|\btalent (solutions|partners|group)\b|\bplacements?\b|headhunt|\brpo\b|\bpersonnel\b|workforce solutions|employment (agency|services)/i,
    campaign: /staffing|recruiting desk/i,
  },
  "private-equity": {
    company: /private equity|buyout|holdco|independent sponsor|search fund/i,
    campaign: /\bPE\b|holdco|portfolio console|dinner .* investors|pe operators/i,
  },
  venture: { company: /\bventures?\b|venture capital|\bvc\b/i, campaign: /\bVC\b/, domain: /\.vc$/i },
  restaurants: {
    company: /restaurant|\bgrill\b|pizz|bistro|tavern|\bcaf[eé]\b|\bbbq\b|barbecue|steakhouse|eatery|\bdiner\b|hospitality group|taqueria|brasserie|trattoria/i,
    campaign: /restaurant groups|mucho gusto/i,
  },
  consulting: { company: /consult|advisory|advisors/i, campaign: /consultants|advisory firms/i },
  accounting: { company: /\bcpas?\b|accounting|accountants|bookkeeping/i, campaign: /\bCPA\b|accounting/i },
  "real-estate": { company: /realty|real estate|\bproperties\b|property (group|management)/i, campaign: /real estate|property/i },
  law: { company: /\blaw\b|legal|attorneys?/i, campaign: /law firms|immigration law/i },
};

export function autoTag(db: DatabaseSync) {
  const people = db
    .prepare(
      `select p.id, coalesce(p.company,'') as co, lower(coalesce(p.email,'')) as email,
              (select group_concat(c.name, ' | ') from memberships m join campaigns c on c.id = m.ref_id
                where m.person_id = p.id and m.kind = 'campaign') as camps
         from people p`,
    )
    .all() as { id: number; co: string; email: string; camps: string | null }[];
  const ins = db.prepare("insert or ignore into tags (person_id, tag, source) values (?, ?, 'auto')");
  db.exec("begin");
  try {
    db.exec("delete from tags where source = 'auto'");
    let n = 0;
    for (const p of people) {
      const domain = p.email.split("@")[1] ?? "";
      for (const [tag, r] of Object.entries(RULES)) {
        if ((r.company && r.company.test(p.co)) || (r.campaign && p.camps && r.campaign.test(p.camps)) || (r.domain && r.domain.test(domain))) {
          ins.run(p.id, tag);
          n++;
        }
      }
    }
    db.exec("commit");
    return n;
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
}

export function setTag(db: DatabaseSync, ids: number[], tag: string, on: boolean) {
  // Removing keeps a 'removed' row so the auto rebuild does not put the tag back.
  const st = db.prepare("insert into tags (person_id, tag, source) values (?, ?, ?) on conflict (person_id, tag) do update set source = excluded.source");
  for (const id of ids) st.run(id, tag, on ? "manual" : "removed");
  return ids.length;
}

export function tagCounts(db: DatabaseSync) {
  return Object.fromEntries((db.prepare("select tag, count(*) n from tags where source != 'removed' group by tag").all() as { tag: string; n: number }[]).map((r) => [r.tag, r.n])) as Record<string, number>;
}
