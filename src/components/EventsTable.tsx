"use client";

import { Fragment, useMemo, useState } from "react";
import { input } from "./Page";

// The Events workspace's sponsors and venues: one sortable, filterable table each.
// Rows come from ws_people; the structured fields live in its data column (see build-seed.py).

type Ev = { what?: string; url?: string; date?: string | null };
export type EventsRow = {
  key: string; name: string; org: string | null; email: string | null; project: string | null; note: string | null; last_contact_at: string | null;
  d: {
    type?: "sponsor" | "venue"; stage?: string; cash_tier?: number; category?: string; confidence?: string; kind?: string; nyc?: string; website?: string;
    target_title?: string; named_contact?: { name?: string; title?: string; source_url?: string } | null; evidence?: Ev[]; events_found?: string;
    funding?: string; why_fit?: string; venue_type?: string; neighborhood?: string; address?: string; capacity_standing?: number | null;
    capacity_seated?: number | null; min_spend?: number | null; price_note?: string | null; booking?: { email?: string; form_url?: string; listing_url?: string };
    zero_proof?: string | null;
  };
};

const SERIES: Record<string, string> = { operators: "Operators", builders: "Builders", all: "Both" };
const CASH: Record<number, { label: string; cls: string }> = {
  1: { label: "Proven cash", cls: "bg-success-soft text-success" },
  2: { label: "Co-host", cls: "bg-warning-soft text-warning" },
  3: { label: "Credits / product", cls: "bg-surface-hover text-dim" },
};
const CONF: Record<string, number> = { high: 0, medium: 1, low: 2 };
const STAGES = ["prospect", "pitched", "call booked", "signed", "paid", "passed"];
const money = (n?: number | null) => (n == null ? null : `$${n.toLocaleString()}`);

type Col<T> = { id: string; label: string; sort: (r: T) => string | number | null; cell: (r: T) => React.ReactNode; cls?: string };

function Pill({ children, cls = "bg-surface-hover text-muted" }: { children: React.ReactNode; cls?: string }) {
  return <span className={`inline-flex whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold ${cls}`}>{children}</span>;
}

function Select({ value, onChange, options, label }: { value: string; onChange: (v: string) => void; options: [string, string][]; label: string }) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-dim">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="rounded-md border border-border bg-surface px-2 py-1 text-xs font-semibold text-ink focus:border-primary focus:outline-none">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

function Detail({ r }: { r: EventsRow }) {
  const d = r.d;
  const links = [
    d.website && { label: "Website", url: d.website.startsWith("http") ? d.website : `https://${d.website}` },
    d.booking?.form_url && { label: "Booking form", url: d.booking.form_url },
    d.booking?.listing_url && { label: "Listing", url: d.booking.listing_url },
  ].filter(Boolean) as { label: string; url: string }[];
  return (
    <div className="grid gap-4 px-4 pb-4 pt-1 text-[12.5px] leading-relaxed text-muted md:grid-cols-[1fr_1fr]">
      <div className="min-w-0 space-y-2">
        {d.why_fit && <p className="text-ink">{d.why_fit}</p>}
        {d.type === "sponsor" && (
          <p>
            <span className="text-dim">Pitch to:</span> {d.named_contact?.name ? `${d.named_contact.name}, ${d.named_contact.title ?? ""}` : d.target_title || "unknown"}
            {d.funding && <><br /><span className="text-dim">Stage:</span> {d.funding}</>}
          </p>
        )}
        {d.type === "venue" && (
          <p>
            {[d.venue_type, d.neighborhood, d.address].filter(Boolean).join(" · ")}
            {d.price_note && <><br /><span className="text-dim">Price:</span> {d.price_note}</>}
            {d.zero_proof && <><br /><span className="text-dim">Zero-proof:</span> {d.zero_proof}</>}
          </p>
        )}
        {(r.email || d.booking?.email) && <p className="select-all text-ink">{r.email || d.booking?.email}</p>}
        {links.length > 0 && (
          <p className="flex flex-wrap gap-3">
            {links.map((l) => <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="font-semibold text-primary hover:underline">{l.label}</a>)}
          </p>
        )}
      </div>
      <div className="min-w-0">
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-dim">Evidence</div>
        <ul className="space-y-1">
          {(d.evidence ?? []).map((e, i) => (
            <li key={i} className="min-w-0">
              {e.url ? <a href={e.url} target="_blank" rel="noreferrer" className="hover:text-ink hover:underline">{e.what || e.url}</a> : e.what}
              {e.date && <span className="text-dim"> · {e.date}</span>}
            </li>
          ))}
          {!(d.evidence ?? []).length && <li className="text-dim">None recorded</li>}
        </ul>
      </div>
    </div>
  );
}

function Table<T extends EventsRow>({ rows, cols, initial }: { rows: T[]; cols: Col<T>[]; initial: { col: string; dir: 1 | -1 } }) {
  const [sort, setSort] = useState(initial);
  const [open, setOpen] = useState<string | null>(null);
  const sorted = useMemo(() => {
    const c = cols.find((x) => x.id === sort.col) ?? cols[0];
    return [...rows].sort((a, b) => {
      const x = c.sort(a), y = c.sort(b);
      if (x == null && y == null) return a.name.localeCompare(b.name);
      if (x == null) return 1; // blanks always last
      if (y == null) return -1;
      const r = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
      return r * sort.dir || a.name.localeCompare(b.name);
    });
  }, [rows, cols, sort]);

  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-surface">
      <table className="w-full min-w-[820px] text-left text-[13px]">
        <thead>
          <tr className="border-b border-border">
            {cols.map((c) => (
              <th key={c.id} className={`px-3 py-2 ${c.cls ?? ""}`}>
                <button
                  type="button"
                  onClick={() => setSort((s) => ({ col: c.id, dir: s.col === c.id ? (s.dir === 1 ? -1 : 1) : 1 }))}
                  className={`inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide ${sort.col === c.id ? "text-ink" : "text-dim hover:text-ink"}`}>
                  {c.label}
                  <span className="w-2 text-[10px]">{sort.col === c.id ? (sort.dir === 1 ? "▲" : "▼") : ""}</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <Fragment key={r.key}>
              <tr onClick={() => setOpen(open === r.key ? null : r.key)} className={`cursor-pointer border-b border-border-soft align-top transition hover:bg-surface-hover ${open === r.key ? "bg-surface-hover" : ""}`}>
                {cols.map((c) => <td key={c.id} className={`px-3 py-2.5 ${c.cls ?? ""}`}>{c.cell(r)}</td>)}
              </tr>
              {open === r.key && (
                <tr className="border-b border-border-soft bg-surface-hover/40">
                  <td colSpan={cols.length}><Detail r={r} /></td>
                </tr>
              )}
            </Fragment>
          ))}
          {!sorted.length && (
            <tr><td colSpan={cols.length} className="px-3 py-8 text-center text-sm text-dim">Nothing matches these filters</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

const nameCell = (r: EventsRow) => (
  <div className="min-w-[160px]">
    <div className="font-semibold text-ink">{r.org || r.name}</div>
    {r.org && r.name !== r.org && <div className="text-xs text-dim">{r.name}</div>}
  </div>
);
const seriesCell = (r: EventsRow) => <Pill>{SERIES[r.project ?? "all"] ?? r.project}</Pill>;
const confCell = (r: EventsRow) => <span className="capitalize text-muted">{r.d.confidence ?? ""}</span>;
const stageCell = (r: EventsRow) => {
  const s = r.d.stage ?? "prospect";
  return <Pill cls={s === "paid" || s === "signed" ? "bg-success-soft text-success" : s === "passed" ? "bg-destructive-soft text-destructive" : s === "prospect" ? "bg-surface-hover text-dim" : "bg-primary-soft text-primary"}>{s}</Pill>;
};

export function EventsTable({ rows }: { rows: EventsRow[] }) {
  const sponsors = rows.filter((r) => r.d.type === "sponsor");
  const venues = rows.filter((r) => r.d.type === "venue");
  const [tab, setTab] = useState<"sponsors" | "venues">("sponsors");
  const [q, setQ] = useState("");
  const [series, setSeries] = useState("any");
  const [cash, setCash] = useState("any");
  const [kind, setKind] = useState("any");
  const [stage, setStage] = useState("any");
  const [vtype, setVtype] = useState("any");
  const [min, setMin] = useState("any");

  const match = (r: EventsRow) =>
    (!q || [r.name, r.org, r.d.category, r.d.neighborhood, r.d.venue_type, r.note].join(" ").toLowerCase().includes(q.toLowerCase())) &&
    (series === "any" || r.project === series || r.project === "all") &&
    (stage === "any" || (r.d.stage ?? "prospect") === stage);

  const sp = sponsors.filter((r) => match(r) && (cash === "any" || String(r.d.cash_tier ?? 3) === cash) && (kind === "any" || (r.d.kind ?? "established") === kind));
  const vn = venues.filter((r) => {
    const m = r.d.min_spend;
    return match(r) && (vtype === "any" || (r.d.venue_type ?? "").toLowerCase().includes(vtype)) &&
      (min === "any" || (min === "unknown" ? m == null : m != null && m <= Number(min)));
  });

  const sponsorCols: Col<EventsRow>[] = [
    { id: "name", label: "Company", sort: (r) => (r.org || r.name).toLowerCase(), cell: nameCell },
    { id: "cash", label: "Cash", sort: (r) => r.d.cash_tier ?? 3, cell: (r) => <Pill cls={CASH[r.d.cash_tier ?? 3].cls}>{CASH[r.d.cash_tier ?? 3].label}</Pill> },
    { id: "series", label: "Series", sort: (r) => r.project ?? "", cell: seriesCell },
    { id: "category", label: "Category", sort: (r) => r.d.category ?? null, cell: (r) => <span className="text-muted">{r.d.category}</span> },
    { id: "kind", label: "Size", sort: (r) => r.d.kind ?? "established", cell: (r) => <span className="text-muted">{r.d.kind === "startup" ? `Startup${r.d.funding ? ` · ${r.d.funding}` : ""}` : "Established"}</span> },
    { id: "events", label: "Events", sort: (r) => r.d.evidence?.length ?? 0, cell: (r) => <span className="tabular-nums text-muted">{r.d.events_found ?? r.d.evidence?.length ?? 0}</span>, cls: "text-right" },
    { id: "conf", label: "Confidence", sort: (r) => CONF[r.d.confidence ?? "low"] ?? 3, cell: confCell },
    { id: "stage", label: "Stage", sort: (r) => STAGES.indexOf(r.d.stage ?? "prospect"), cell: stageCell },
  ];
  const venueCols: Col<EventsRow>[] = [
    { id: "name", label: "Venue", sort: (r) => r.name.toLowerCase(), cell: nameCell },
    { id: "min", label: "Minimum", sort: (r) => r.d.min_spend ?? null, cell: (r) => <span className="tabular-nums font-semibold text-ink">{money(r.d.min_spend) ?? <span className="font-normal text-dim">ask</span>}</span>, cls: "text-right" },
    { id: "type", label: "Type", sort: (r) => r.d.venue_type ?? null, cell: (r) => <span className="capitalize text-muted">{r.d.venue_type}</span> },
    { id: "area", label: "Area", sort: (r) => r.d.neighborhood ?? null, cell: (r) => <span className="text-muted">{r.d.neighborhood}</span> },
    { id: "standing", label: "Standing", sort: (r) => r.d.capacity_standing ?? null, cell: (r) => <span className="tabular-nums text-muted">{r.d.capacity_standing ?? ""}</span>, cls: "text-right" },
    { id: "seated", label: "Seated", sort: (r) => r.d.capacity_seated ?? null, cell: (r) => <span className="tabular-nums text-muted">{r.d.capacity_seated ?? ""}</span>, cls: "text-right" },
    { id: "series", label: "Series", sort: (r) => r.project ?? "", cell: seriesCell },
    { id: "conf", label: "Confidence", sort: (r) => CONF[r.d.confidence ?? "low"] ?? 3, cell: confCell },
    { id: "stage", label: "Stage", sort: (r) => STAGES.indexOf(r.d.stage ?? "prospect"), cell: stageCell },
  ];

  const tabs = [
    { id: "sponsors" as const, label: "Sponsors", n: sponsors.length },
    { id: "venues" as const, label: "Venues", n: venues.length },
  ];
  const stageOpts: [string, string][] = [["any", "Any"], ...STAGES.map((s) => [s, s] as [string, string])];

  return (
    <div className="mt-5 flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-0.5 rounded-lg border border-border bg-surface p-0.5 text-xs" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition ${tab === t.id ? "bg-surface-hover text-ink" : "text-muted hover:text-ink"}`}>
              {t.label}<span className="tabular-nums font-medium text-dim">{t.n}</span>
            </button>
          ))}
        </div>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tab === "sponsors" ? "Search company or category" : "Search venue or area"} className={`${input} w-56 py-1 text-xs`} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Select label="Series" value={series} onChange={setSeries} options={[["any", "Any"], ["operators", "Operators"], ["builders", "Builders"]]} />
        {tab === "sponsors" ? (
          <>
            <Select label="Cash" value={cash} onChange={setCash} options={[["any", "Any"], ["1", "Proven cash"], ["2", "Co-host"], ["3", "Credits / product"]]} />
            <Select label="Size" value={kind} onChange={setKind} options={[["any", "Any"], ["established", "Established"], ["startup", "Startup"]]} />
          </>
        ) : (
          <>
            <Select label="Type" value={vtype} onChange={setVtype} options={[["any", "Any"], ["cafe", "Cafe"], ["bar", "Bar"], ["restaurant", "Restaurant"]]} />
            <Select label="Minimum" value={min} onChange={setMin} options={[["any", "Any"], ["500", "$500 or less"], ["1000", "$1,000 or less"], ["unknown", "Not published"]]} />
          </>
        )}
        <Select label="Stage" value={stage} onChange={setStage} options={stageOpts} />
        <span className="ml-auto text-xs tabular-nums text-dim">{(tab === "sponsors" ? sp : vn).length} shown · click a row for details</span>
      </div>
      {tab === "sponsors"
        ? <Table key="s" rows={sp} cols={sponsorCols} initial={{ col: "cash", dir: 1 }} />
        : <Table key="v" rows={vn} cols={venueCols} initial={{ col: "min", dir: 1 }} />}
    </div>
  );
}
