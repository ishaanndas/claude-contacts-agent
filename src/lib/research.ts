import Anthropic from "@anthropic-ai/sdk";
import type { DatabaseSync } from "node:sqlite";
import { now } from "./db.ts";
import { personDetail } from "./queries.ts";
import { newPart } from "./text.ts";
import { resolvePhoto } from "./photos.ts";

// A short profile of one person: who they are from the web, and where things stand with
// Ishaan from the hub's own records. Made once per person, on opening their panel or on
// demand, and kept until someone presses Refresh.

export type Research = {
  headline: string;
  summary: string;
  company: { name: string; about: string } | null;
  background: string[];
  with_ishaan: string[];
  talking_points: string[];
  links: { label: string; url: string }[];
  match: "confirmed" | "likely" | "unsure";
  match_note: string;
};

export type ResearchRow = { data: Research; model: string | null; cost_usd: number | null; searches: number | null; trigger: string | null; created_at: string };

const MODEL = "claude-opus-5-5";
// Opus 5.5 list prices per token, and $10 per 1,000 web searches.
const PRICE = { in: 4 / 1e6, out: 20 / 1e6, cacheRead: 0.2 / 1e6, cacheWrite: 5 / 1e6, search: 0.01 };
// Opening a panel starts research on its own at most this many times a day; the button always works.
export const AUTO_PER_DAY = 40;

const SYSTEM = `You research one person for Ishaan Das, who runs TechBrig, an AI adoption firm in New York. He is about to look at this person's record in his contacts app and wants a quick, accurate picture of who they are.

Use web search to find the person. Start with their name plus company, title, LinkedIn handle or email domain. Two or three searches are usually enough; stop once you have a clear picture.

Rules:
- Only state what a source or the records below actually say. No guesses about age, background, intent or interests. If the web has nothing reliable, say so plainly.
- Common names: check that what you found matches the company, title, city or handles we have. Set "match" to confirmed, likely or unsure, and say why in match_note. Never mix two people.
- "with_ishaan" comes only from the records below (events, campaigns, messages, notes, calls): how they are connected and where the last conversation stands. Leave it empty if there is nothing.
- "talking_points": two or three short, specific things Ishaan could bring up, each tied to a fact above. Empty if nothing specific.
- Plain, short sentences. No em dashes or en dashes. No marketing words.
- "links": the sources you relied on and their own pages (LinkedIn, company site, X), with real URLs from the search results only.

Reply with one JSON object and nothing else, in this shape:
{"headline": "one line: role and company", "summary": "two to four sentences", "company": {"name": "", "about": "one sentence on what it does"} or null, "background": ["facts: past roles, education, notable work"], "with_ishaan": [""], "talking_points": [""], "links": [{"label": "", "url": ""}], "match": "confirmed|likely|unsure", "match_note": ""}`;

function context(db: DatabaseSync, id: number) {
  const d = personDetail(id);
  if (!d) throw new Error("Person not found");
  const p = d.person;
  const extra = p.extra ? JSON.parse(p.extra) : {};
  const luma = extra.luma ?? {};
  const emails = d.ids.filter((i) => i.kind === "email").map((i) => i.value);
  const events = d.memberships.filter((m) => m.kind === "event").map((m) => `${m.name ?? m.ref_id} (${m.state === "checked_in" ? "came" : m.state})`);
  const camps = d.memberships.filter((m) => m.kind === "campaign").map((m) => m.name).filter(Boolean);
  const msgs = d.touches
    .filter((t) => !(t.data && JSON.parse(t.data).auto))
    .slice(-10)
    .map((t) => `[${t.at.slice(0, 10)} ${t.channel}${t.channel === "meeting" ? "" : t.dir === "out" ? ", Ishaan's side" : ", from them"}]${t.subject ? ` ${t.subject}:` : ""} ${newPart(t.body).replace(/\s+/g, " ").slice(0, 500)}`);
  return [
    `Name: ${p.full_name}`,
    p.title ? `Title: ${p.title}` : "",
    p.company ? `Company: ${p.company}` : "",
    p.location ? `Location: ${p.location}` : "",
    emails.length ? `Emails: ${emails.join(", ")}` : "",
    p.linkedin ? `LinkedIn: ${p.linkedin}` : "",
    p.website ? `Website: ${p.website}` : "",
    luma.bio ? `Their Luma bio: ${luma.bio}` : "",
    luma.twitter ? `X: @${luma.twitter}` : "",
    luma.instagram ? `Instagram: @${luma.instagram}` : "",
    luma.attended != null ? `Luma events attended overall: ${luma.attended}${luma.hosted ? `, hosted: ${luma.hosted}` : ""}` : "",
    p.who ? `Ishaan's category for them: ${p.who}` : "",
    `Status in Ishaan's pipeline: ${p.status}`,
    p.note ? `Ishaan's note: ${p.note}` : "",
    extra.working_on ? `Told Ishaan at an event they are working on: ${extra.working_on}${extra.looking_for ? `; looking for: ${extra.looking_for}` : ""}` : "",
    events.length ? `Ishaan's events they were on the list for: ${events.join("; ")}` : "",
    camps.length ? `Outreach campaigns they were in: ${camps.join("; ")}` : "",
    msgs.length ? `Latest messages and calls (oldest first):\n${msgs.join("\n")}` : "No messages yet.",
    `Today: ${new Date().toISOString().slice(0, 10)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function parse(text: string): Research {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("The research came back empty");
  const j = JSON.parse(m[0]);
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x: string) => x.trim()) : []);
  const clean = (s: unknown) => String(s ?? "").replace(/\s*[—–]\s*/g, ", ").trim();
  return {
    headline: clean(j.headline),
    summary: clean(j.summary),
    company: j.company?.name ? { name: clean(j.company.name), about: clean(j.company.about) } : null,
    background: arr(j.background).map(clean),
    with_ishaan: arr(j.with_ishaan).map(clean),
    talking_points: arr(j.talking_points).map(clean),
    links: (Array.isArray(j.links) ? j.links : []).filter((l: any) => typeof l?.url === "string" && /^https?:\/\//.test(l.url)).slice(0, 8).map((l: any) => ({ label: clean(l.label) || new URL(l.url).hostname, url: l.url })),
    match: ["confirmed", "likely", "unsure"].includes(j.match) ? j.match : "unsure",
    match_note: clean(j.match_note),
  };
}

export function getResearch(db: DatabaseSync, id: number): ResearchRow | null {
  const r = db.prepare("select * from person_research where person_id = ?").get(id) as Record<string, any> | undefined;
  return r ? { data: JSON.parse(r.data), model: r.model, cost_usd: r.cost_usd, searches: r.searches, trigger: r.trigger, created_at: r.created_at } : null;
}

// How many automatic runs are left today (New York day).
export function autoLeft(db: DatabaseSync) {
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const n = (db.prepare("select count(*) n from person_research where trigger = 'auto' and created_at >= ?").get(`${day}T05:00:00`) as { n: number }).n;
  return Math.max(0, AUTO_PER_DAY - n);
}

export async function runResearch(db: DatabaseSync, id: number, trigger: "auto" | "manual"): Promise<ResearchRow> {
  await resolvePhoto(db, id).catch(() => null); // the Luma bio feeds the prompt
  const client = new Anthropic();
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: context(db, id) }];
  let cost = 0;
  let searches = 0;
  let text = "";
  for (let turn = 0; turn < 4; turn++) {
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low" },
      system: SYSTEM,
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 4 }],
      messages,
    });
    const u = res.usage;
    const s = u.server_tool_use?.web_search_requests ?? 0;
    searches += s;
    cost += (u.input_tokens ?? 0) * PRICE.in + (u.output_tokens ?? 0) * PRICE.out + (u.cache_read_input_tokens ?? 0) * PRICE.cacheRead + (u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite + s * PRICE.search;
    if (res.stop_reason === "refusal") throw new Error("The model declined to research this person");
    text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    if (res.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: res.content });
  }
  const data = parse(text);
  const at = now();
  db.prepare(
    `insert into person_research (person_id, data, model, cost_usd, searches, trigger, created_at) values (?,?,?,?,?,?,?)
     on conflict (person_id) do update set data = excluded.data, model = excluded.model, cost_usd = excluded.cost_usd, searches = excluded.searches, trigger = excluded.trigger, created_at = excluded.created_at`,
  ).run(id, JSON.stringify(data), MODEL, Math.round(cost * 10000) / 10000, searches, trigger, at);
  return { data, model: MODEL, cost_usd: cost, searches, trigger, created_at: at };
}
