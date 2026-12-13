import Link from "next/link";
import { Page, PageHeader, GroupLabel } from "@/components/Page";
import { Segmented } from "@/components/Segmented";
import { HeldList, ReadyQueue, type SortId } from "@/components/ReadyQueue";
import { ReadyFilters } from "@/components/ReadyFilters";
import { EventNotes } from "@/components/EventNotes";
import { listNotes, noteEvents } from "@/lib/event-notes";
import { getDb } from "@/lib/db";
import { buildQueue, readySummary, recentSends, type Held } from "@/lib/ready";
import { EVENT, LANES, type LaneId } from "@/lib/followup-config";
import { day } from "@/lib/format";

export const dynamic = "force-dynamic";

const LANE_IDS: LaneId[] = ["waiting", "hot", "event", "later"];
const SORTS: SortId[] = ["lane", "campaign", "newest", "oldest"];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const tally = (xs: string[]) => [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));

export default async function ReadyPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const lane = LANE_IDS.find((l) => l === sp.lane);
  const view = sp.view === "grouped" ? "grouped" : sp.view === "list" ? "list" : "cards";
  const sort = SORTS.find((x) => x === sp.sort) ?? "lane";
  const db = getDb();
  const events = noteEvents(db);
  // Event filter: that event's guest notes instead of the follow-up queue.
  const ev = events.find((e) => e.id === one(sp.event));
  if (ev) {
    const term = one(sp.q).trim().toLowerCase();
    const notes = listNotes(db, ev.id).filter((n) => !term || [n.name, n.company, n.email, n.title, n.angle].some((x) => x?.toLowerCase().includes(term)));
    return (
      <Page>
        <PageHeader title="Ready to send" summary={`${ev.name} · personal notes to guests`} />
        <div className="mt-4">
          <ReadyFilters campaigns={[]} signers={[]} events={events} eventOnly />
        </div>
        <EventNotes key={ev.id} event={ev.id} notes={notes} />
      </Page>
    );
  }
  const q = buildQueue(db);
  // Filters, as on People: search, campaign, who signs (the mailbox's owner), restaurants or not.
  const f = { q: one(sp.q).trim().toLowerCase(), campaign: one(sp.campaign), signer: one(sp.signer), type: one(sp.type) };
  const NO_CAMPAIGN = "No campaign";
  const filtered = q.items.filter(
    (i) =>
      (!f.q || [i.name, i.company, i.email, i.to].some((x) => x?.toLowerCase().includes(f.q))) &&
      (!f.campaign || (i.campaign ?? NO_CAMPAIGN) === f.campaign) &&
      (!f.signer || i.signer === f.signer) &&
      (!f.type || (f.type === "restaurants") === i.restaurant),
  );
  const items = lane ? filtered.filter((i) => i.lane === lane) : filtered;
  const sentToday = recentSends(db, 200).filter((s) => s.status.startsWith("sent") && s.at.slice(0, 10) === new Date().toISOString().slice(0, 10)).length;
  const groups = [
    { lane: "waiting", label: "Waiting on you", aside: "they wrote last, newest first; no auto draft" },
    { lane: "hot", label: "Hot", aside: `every ${LANES.hot.everyDays} days, up to ${LANES.hot.maxTouches} touches` },
    { lane: "event", label: "Event", aside: `every ${LANES.event.everyDays} days until ${day(EVENT.until)}` },
    { lane: "later", label: "Later", aside: "monthly check-ins" },
  ];
  const sum = readySummary(q, db);
  const href = (v?: string, w: string = view) => {
    const n = new URLSearchParams();
    if (v) n.set("lane", v);
    if (w !== "cards") n.set("view", w);
    if (sort !== "lane") n.set("sort", sort);
    for (const k of ["q", "campaign", "signer", "type"] as const) if (f[k]) n.set(k, one(sp[k]));
    return `/ready${n.size ? `?${n}` : ""}`;
  };
  const laneCount = (l: LaneId) => filtered.filter((i) => i.lane === l).length;
  const time = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  const byReason = new Map<string, number>();
  for (const e of q.excluded) {
    const k = e.reason.replace(/ \d{4}-\d\d-\d\d.*$/, "").replace(/: .*$/, "");
    byReason.set(k, (byReason.get(k) ?? 0) + 1);
  }
  return (
    <Page>
      <PageHeader
        title="Ready to send"
        summary={sum.prepared?.today ? `Prepared by ${sum.prepared.by} at ${time(sum.prepared.at)}` : "Not prepared yet today"}
        actions={
          <Link href="/follow-up" className="text-xs font-semibold text-muted hover:text-ink">
            Follow up lists
          </Link>
        }
      />
      <div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-6">
        {[
          { label: "Due", n: sum.total },
          { label: "Ticked", n: sum.ticked },
          { label: "Needs you", n: sum.needs_you, warn: sum.needs_you > 0 },
          { label: "Waiting", n: q.counts.waiting },
          { label: "Hot", n: q.counts.hot },
          { label: "Event", n: q.counts.event },
        ].map((x) => (
          <div key={x.label} className={`rounded-lg border px-3 py-2 ${x.warn ? "border-warning bg-warning-soft" : "border-border bg-surface"}`}>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-dim">{x.label}</div>
            <div className="font-serif text-2xl tabular-nums text-ink">{x.n}</div>
          </div>
        ))}
      </div>
      <SetAside held={sum.held_today} extra={[q.counts.later ? `${q.counts.later} monthly check-in${q.counts.later === 1 ? "" : "s"}` : "", sentToday ? `${sentToday} sent today` : ""].filter(Boolean)} />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Segmented
          value={lane ?? "all"}
          options={[
            { value: "all", label: "Everything", href: href(), count: filtered.length },
            ...LANE_IDS.map((l) => ({ value: l, label: LANES[l].label, href: href(l), count: laneCount(l) })),
          ]}
        />
        <Segmented
          value={view}
          options={[
            { value: "cards", label: "Expanded", href: href(lane, "cards") },
            { value: "list", label: "Compact", href: href(lane, "list") },
            { value: "grouped", label: "Grouped by wording", href: href(lane, "grouped") },
          ]}
        />
      </div>
      <div className="mt-2">
        <ReadyFilters campaigns={tally(q.items.map((i) => i.campaign ?? NO_CAMPAIGN))} signers={tally(q.items.map((i) => i.signer))} events={events} />
      </div>
      {items.length ? (
        <ReadyQueue items={items} groups={groups} view={view} sort={sort} />
      ) : (
        <p className="mt-8 rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted">{filtered.length === q.items.length ? "Nothing due today." : "Nothing matches these filters."}</p>
      )}
      {q.held.length > 0 && (
        <section className="mt-10">
          <GroupLabel aside="hidden until the date, or until they write">Skipped and snoozed</GroupLabel>
          <HeldList held={q.held} />
        </section>
      )}
      <section className="mt-10 space-y-2 text-[13px] text-muted">
        <details className="rounded-xl border border-border bg-surface px-4 py-2">
          <summary className="cursor-pointer font-semibold text-ink">Coming up ({q.notDue.length})</summary>
          <ul className="mt-2 space-y-0.5">
            {[...q.notDue].sort((a, b) => a.due_on.localeCompare(b.due_on)).map((n) => (
              <li key={n.id}>
                {n.name} <span className="text-dim">· {LANES[n.lane].label} · due {day(n.due_on)}</span>
              </li>
            ))}
          </ul>
        </details>
        <details className="rounded-xl border border-border bg-surface px-4 py-2">
          <summary className="cursor-pointer font-semibold text-ink">Left out ({q.excluded.length})</summary>
          <p className="mt-2 text-xs text-dim">{[...byReason].map(([k, n]) => `${k}: ${n}`).join(" · ")}</p>
          <ul className="mt-2 space-y-0.5">
            {q.excluded
              .filter((e) => !/^Closed/.test(e.reason))
              .map((e) => (
                <li key={e.id}>
                  {e.name}
                  {e.company ? <span className="text-dim"> ({e.company})</span> : null} <span className="text-dim">· {e.reason}</span>
                </li>
              ))}
          </ul>
        </details>
      </section>
    </Page>
  );
}

// One line: how many were set aside today and why; the full list folds open.
function SetAside({ held, extra }: { held: Held[]; extra: string[] }) {
  const snoozed = held.filter((h) => h.kind === "snooze").length;
  const why = held.filter((h) => h.reason);
  const line = held.length
    ? `Set aside today: ${held.length} (${snoozed} snoozed, ${held.length - snoozed} skipped)${why.length ? `. ${why.slice(0, 3).map((h) => `${h.name}: ${h.reason}`).join("; ")}${why.length > 3 ? ` and ${why.length - 3} more with reasons` : ""}` : ""}`
    : "Nothing skipped or snoozed today";
  return (
    <details className="mt-2 text-[12px] text-muted">
      <summary className="cursor-pointer py-1">{[...extra, line].join(" · ")}</summary>
      {held.length > 0 && (
        <ul className="mt-1 space-y-0.5 pl-4">
          {held.map((h) => (
            <li key={h.id}>
              {h.name} <span className="text-dim">· {h.kind === "snooze" ? `snoozed to ${day(h.until)}` : "skipped today"}{h.reason ? ` · ${h.reason}` : ""}</span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
