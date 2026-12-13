import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./db.ts";
import { addMembership, upsertPerson } from "./people.ts";

// People search is free (first name, masked last name, title, company).
// Enrichment (full name, email, LinkedIn) costs one credit per person and only
// runs from an explicit Enrich click or an explicit "enrich" ask in chat.
const BASE = "https://api.apollo.io/api/v1";

async function apollo<T = any>(path: string, body: unknown): Promise<T> {
  const k = process.env.APOLLO_API_KEY;
  if (!k) throw new Error("APOLLO_API_KEY is not set");
  for (let a = 0; a < 4; a++) {
    const res = await fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Api-Key": k, "Cache-Control": "no-cache" }, body: JSON.stringify(body) });
    if (res.ok) return (await res.json()) as T;
    if (res.status !== 429 && res.status < 500) throw new Error(`Apollo ${res.status}: ${(await res.text()).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 3000 * (a + 1)));
  }
  throw new Error("Apollo gave up");
}

export type SearchParams = {
  titles?: string[];
  locations?: string[];
  keywords?: string;
  industries?: string[];
  sizes?: string[]; // "11,50"
  seniorities?: string[];
  per_page?: number;
  page?: number;
};

export type Found = {
  apollo_id: string;
  first_name: string;
  last_name: string;
  title: string | null;
  company: string | null;
  location: string | null;
  has_email: boolean;
  has_phone?: boolean;
  refreshed?: string | null;
  org_has_phone?: boolean;
  org_has_size?: boolean;
};

export async function peopleSearch(p: SearchParams): Promise<{ total: number; people: Found[] }> {
  const j = await apollo("/mixed_people/api_search", {
    page: p.page ?? 1,
    per_page: Math.min(p.per_page ?? 25, 100),
    person_titles: p.titles?.length ? p.titles : undefined,
    include_similar_titles: true,
    person_locations: p.locations?.length ? p.locations : undefined,
    person_seniorities: p.seniorities?.length ? p.seniorities : undefined,
    q_keywords: p.keywords || undefined,
    q_organization_keyword_tags: p.industries?.length ? p.industries : undefined,
    organization_num_employees_ranges: p.sizes?.length ? p.sizes : undefined,
  });
  const people = (j.people || []).map((x: any) => ({
    apollo_id: x.id,
    first_name: x.first_name,
    last_name: x.last_name || x.last_name_obfuscated || "",
    title: x.title ?? null,
    company: x.organization?.name ?? x.organization_name ?? null,
    location: [x.city, x.state].filter(Boolean).join(", ") || null,
    has_email: Boolean(x.has_email ?? true),
    has_phone: x.has_direct_phone === "Yes" || x.has_direct_phone === true,
    refreshed: x.last_refreshed_at ?? null,
    org_has_phone: Boolean(x.organization?.has_phone),
    org_has_size: Boolean(x.organization?.has_employee_count),
  }));
  return { total: j.total_entries ?? j.pagination?.total_entries ?? people.length, people };
}

// Turns one person into a "more like this" search: same kind of title, same area.
// The company name says which world they're in; a bare title like "Partner" is too broad alone.
const WORLDS: [RegExp, string[]][] = [
  [/capital|equity|holdings|partners|investments?|fund|advisors|ventures|family office/i, ["private equity", "investment management", "venture capital"]],
  [/restaurant|grill|kitchen|pizza|cafe|coffee|bistro|bar\b|tavern|hospitality|food/i, ["restaurants", "hospitality", "food & beverages"]],
  [/law|legal|llp|attorneys/i, ["law practice", "legal services"]],
  [/cpa|accounting|tax/i, ["accounting"]],
  [/realty|real estate|properties|development/i, ["real estate"]],
  [/consult/i, ["management consulting"]],
];

const where = (loc?: string | null) => {
  if (!loc) return "New York, US";
  const l = loc.replace(/\bnew york city\b/i, "New York").replace(/\bNYC\b/, "New York").replace(/,\s*(US|USA|United States)$/i, ", US");
  return l.split(",").slice(0, 2).join(",").trim();
};

// "Co-Founder & COO", "Owner / Chef" -> the role Apollo understands.
function coreTitle(title?: string | null) {
  const t = (title || "").split(/[,|/&(]| at | and /i)[0].trim();
  if (/founder/i.test(t)) return "Founder";
  if (/\bowner\b/i.test(t)) return "Owner";
  if (/chief executive|\bceo\b/i.test(t)) return "CEO";
  if (/managing partner/i.test(t)) return "Managing Partner";
  if (/operating partner/i.test(t)) return "Operating Partner";
  if (/\bpartner\b/i.test(t)) return "Partner";
  if (/managing director/i.test(t)) return "Managing Director";
  if (/general manager/i.test(t)) return "General Manager";
  if (/president/i.test(t)) return "President";
  return t || null;
}

// The single most specific search; findSimilar widens it until enough people come back.
export function similarParams(person: { title?: string | null; location?: string | null; company?: string | null }, extra?: string): SearchParams {
  const title = coreTitle(person.title);
  const world = WORLDS.find(([re]) => re.test(`${person.company ?? ""} ${person.title ?? ""}`))?.[1];
  return { titles: title ? [title] : undefined, locations: [where(person.location)], industries: world, keywords: extra || undefined, sizes: world ? ["1,10", "11,50", "51,200", "201,500"] : undefined, per_page: 100 };
}

export async function findSimilar(person: { title?: string | null; location?: string | null; company?: string | null }, extra?: string) {
  const base = similarParams(person, extra);
  const steps: { label: string; params: SearchParams }[] = [
    { label: "same role, area, industry and size", params: base },
    { label: "same role, area and industry", params: { ...base, sizes: undefined } },
    { label: "same role and industry, anywhere in the US", params: { ...base, sizes: undefined, locations: ["United States"] } },
    { label: "same role in the same area", params: { ...base, sizes: undefined, industries: undefined } },
    { label: "same role, anywhere in the US", params: { ...base, sizes: undefined, industries: undefined, locations: ["United States"] } },
  ];
  let best: { label: string; params: SearchParams; total: number; people: Found[] } | null = null;
  for (const st of steps) {
    const r = await peopleSearch(st.params);
    if (!best || r.total > best.total) best = { ...st, ...r };
    if (r.total >= 100) break;
  }
  return best!;
}

export function saveSearch(db: DatabaseSync, title: string, source: string, params: unknown, people: Found[], by: string) {
  return transaction(db, () => {
    const { id } = db.prepare("insert into searches (title, source, params, count, created_by) values (?, ?, ?, ?, ?) returning id").get(title, source, JSON.stringify(params), people.length, by) as { id: number };
    const add = db.prepare("insert into search_results (search_id, idx, data) values (?, ?, ?)");
    people.forEach((p, i) => add.run(id, i, JSON.stringify(p)));
    return id;
  });
}

// Spends one Apollo credit per row. Caller must come from an explicit enrich action.
export async function enrichResults(db: DatabaseSync, searchId: number, idxs: number[]) {
  const rows = db.prepare(`select idx, data from search_results where search_id = ? and person_id is null and idx in (${idxs.map(() => "?").join(",")})`).all(searchId, ...idxs) as { idx: number; data: string }[];
  let saved = 0;
  for (let i = 0; i < rows.length; i += 10) {
    const batch = rows.slice(i, i + 10).map((r) => ({ ...r, d: JSON.parse(r.data) as Found }));
    const j = await apollo("/people/bulk_match", { details: batch.map((b) => ({ id: b.d.apollo_id })), reveal_personal_emails: false });
    transaction(db, () => {
      (j.matches || []).forEach((m: any, k: number) => {
        const b = batch[k];
        if (!m || !b) return;
        const pid = upsertPerson(db, {
          email: m.email,
          linkedin: m.linkedin_url,
          ids: [{ kind: "apollo", value: m.id }],
          first_name: m.first_name,
          last_name: m.last_name,
          full_name: m.name,
          company: m.organization?.name,
          title: m.title,
          location: [m.city, m.state].filter(Boolean).join(", "),
          website: m.organization?.website_url,
        });
        if (pid == null) return;
        addMembership(db, pid, "search", String(searchId), "Enriched", new Date().toISOString());
        db.prepare("update search_results set person_id = ?, data = ? where search_id = ? and idx = ?").run(
          pid,
          JSON.stringify({ ...b.d, last_name: m.last_name, email: m.email, linkedin: m.linkedin_url, email_status: m.email_status }),
          searchId,
          b.idx,
        );
        saved++;
      });
    });
  }
  return { requested: rows.length, saved };
}

// Next page of a saved search, appended to its results. Free; no enrichment.
export async function loadMore(db: DatabaseSync, searchId: number) {
  const s = db.prepare("select params, count from searches where id = ?").get(searchId) as { params: string; count: number } | undefined;
  if (!s) throw new Error("search not found");
  const params = JSON.parse(s.params || "{}") as SearchParams & { total?: number };
  const per = params.per_page ?? 100;
  const page = Math.floor(s.count / per) + 1;
  const r = await peopleSearch({ ...params, per_page: per, page });
  transaction(db, () => {
    const add = db.prepare("insert or ignore into search_results (search_id, idx, data) values (?, ?, ?)");
    r.people.forEach((p, i) => add.run(searchId, s.count + i, JSON.stringify(p)));
    db.prepare("update searches set count = count + ? where id = ?").run(r.people.length, searchId);
  });
  return { added: r.people.length, total: r.total };
}
