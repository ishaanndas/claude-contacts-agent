import Link from "next/link";
import { Page, PageHeader, GroupLabel } from "@/components/Page";
import { Segmented } from "@/components/Segmented";
import { SimplePeople } from "@/components/SimplePeople";
import { eventsList, regulars } from "@/lib/queries";
import { WHO } from "@/lib/constants";

export const dynamic = "force-dynamic";

export default async function EventsPage({ searchParams }: PageProps<"/events">) {
  const sp = await searchParams;
  const view = sp.view === "regulars" ? "regulars" : "events";
  const who = typeof sp.who === "string" ? sp.who : undefined;
  const events = eventsList();
  const guests = events.reduce((n, e) => n + e.guests, 0);

  const byYear = new Map<string, typeof events>();
  for (const e of events) {
    const y = e.date?.slice(0, 4) ?? "Recent";
    byYear.set(y, [...(byYear.get(y) ?? []), e]);
  }

  return (
    <Page>
      <PageHeader title="Events" summary={`${events.length} events · ${guests.toLocaleString()} registrations`} />
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Segmented
          value={view}
          options={[
            { value: "events", label: "Events", href: "/events" },
            { value: "regulars", label: "Regulars", href: "/events?view=regulars" },
          ]}
        />
        {view === "regulars" && (
          <Segmented
            value={who ?? ""}
            options={[{ value: "", label: "Everyone", href: "/events?view=regulars" }, ...WHO.map((w) => ({ value: w, label: w, href: `/events?view=regulars&who=${w}` }))]}
          />
        )}
      </div>

      {view === "events" ? (
        <div className="mt-6 flex flex-col gap-6">
          {[...byYear].map(([year, list]) => (
            <section key={year}>
              <GroupLabel aside={`${list.length} events`}>{year}</GroupLabel>
              <ul className="overflow-hidden rounded-xl border border-border bg-surface">
                {list.map((e) => (
                  <li key={e.id} className="border-b border-border-soft last:border-0">
                    <Link href={`/events/${encodeURIComponent(e.id)}`} className="flex items-baseline gap-4 px-4 py-2.5 hover:bg-surface-hover">
                      <span className="w-14 shrink-0 text-xs tabular-nums text-muted">{e.date ? new Date(e.date + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""}</span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{e.name}</span>
                      <span className="shrink-0 text-xs tabular-nums text-muted">
                        {e.guests.toLocaleString()} guests{e.checked_in ? ` · ${e.checked_in} came` : ""}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <div className="mt-6">
          <GroupLabel aside="by events attended">Most frequent{who ? ` ${who.toLowerCase()}s` : ""}</GroupLabel>
          <SimplePeople rows={regulars(who, 150).map((r) => ({ ...r, aside: `${r.n} events` }))} />
        </div>
      )}
    </Page>
  );
}
