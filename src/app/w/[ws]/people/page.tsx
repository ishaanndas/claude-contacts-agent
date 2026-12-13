import { notFound } from "next/navigation";
import { Card, GroupLabel, Page, PageHeader } from "@/components/Page";
import { EventsTable, type EventsRow } from "@/components/EventsTable";
import { WsTouchButton } from "@/components/WsTouchButton";
import { getDb } from "@/lib/db";
import { ago, day } from "@/lib/format";
import { isWorkspace, PROJECTS, wsMeta, wsPeople } from "@/lib/workspace";

export const dynamic = "force-dynamic";

const next = (last: string | null, every: number | null) => (every ? (last ? new Date(new Date(last).getTime() + every * 864e5).toISOString().slice(0, 10) : "now") : null);

export default async function WorkspacePeople({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params;
  if (!isWorkspace(ws)) notFound();
  const people = wsPeople(getDb(), ws);
  const projects = PROJECTS[ws] ?? [];
  const { label, people: peopleLabel } = wsMeta(ws);
  const t = new Date().toISOString().slice(0, 10);

  if (ws === "events") {
    const rows: EventsRow[] = people.map((p) => ({
      key: p.key, name: p.name, org: p.org, email: p.email, project: p.project, note: p.note, last_contact_at: p.last_contact_at,
      d: p.data ? JSON.parse(p.data) : {},
    }));
    const n = (type: string) => rows.filter((r) => r.d.type === type).length;
    return (
      <Page wide>
        <PageHeader title={`${label} · ${peopleLabel}`} summary={`${n("sponsor")} sponsors · ${n("venue")} venues`} />
        <EventsTable rows={rows} />
      </Page>
    );
  }

  return (
    <Page wide>
      <PageHeader title={`${label} · ${peopleLabel}`} summary={`${people.length} people across ${projects.filter((p) => p.id !== "all").length} projects`} />
      <div className="mt-6 flex flex-col gap-7">
        {projects.map((pr) => {
          const rows = people.filter((p) => (p.project ?? "all") === pr.id);
          if (!rows.length) return null;
          return (
            <section key={pr.id}>
              <GroupLabel aside={rows.length}>{pr.label}</GroupLabel>
              <Card className="divide-y divide-border-soft">
                {rows.map((p) => {
                  const due = next(p.last_contact_at, p.cadence_days);
                  const overdue = due && (due === "now" || due <= t);
                  return (
                    <div key={p.key} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-4 py-3">
                      <div className="min-w-[220px] flex-1">
                        <div className="text-sm font-semibold text-ink">{p.name}</div>
                        <div className="text-xs text-muted">{[p.role, p.org].filter(Boolean).join(" · ")}</div>
                        {p.email && (
                          <div className="mt-0.5 select-all text-xs text-dim">{p.email}</div>
                        )}
                        {p.note && <p className="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-muted">{p.note}</p>}
                      </div>
                      <div className="w-56 shrink-0 text-xs text-muted">
                        <div>{p.last_contact_at ? `Last contact ${ago(p.last_contact_at)}` : "No contact logged"}</div>
                        {p.last_contact && <div className="truncate text-dim">{p.last_contact}</div>}
                        {p.cadence_days && (
                          <div className={overdue ? "font-semibold text-warning" : "text-dim"}>
                            Every {p.cadence_days} days · {due === "now" ? "check in now" : overdue ? `due ${day(due)}` : `next ${day(due)}`}
                          </div>
                        )}
                        <div className="mt-1.5">
                          <WsTouchButton ws={ws} personKey={p.key} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </Card>
            </section>
          );
        })}
      </div>
    </Page>
  );
}
