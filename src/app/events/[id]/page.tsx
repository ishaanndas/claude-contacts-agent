import { notFound } from "next/navigation";
import { Page, PageHeader } from "@/components/Page";
import { Segmented } from "@/components/Segmented";
import { SimplePeople } from "@/components/SimplePeople";
import { eventPeople } from "@/lib/queries";
import { day } from "@/lib/format";

export const dynamic = "force-dynamic";

const STATE: Record<string, string> = { checked_in: "Came", approved: "Approved", declined: "Declined", waitlist: "Waitlist", pending_approval: "Pending", invited: "Invited" };

export default async function EventPage({ params, searchParams }: PageProps<"/events/[id]">) {
  const id = decodeURIComponent((await params).id);
  const sp = await searchParams;
  const who = typeof sp.who === "string" ? sp.who : undefined;
  const { event, rows, byWho } = eventPeople(id, who);
  if (!event) notFound();
  const all = byWho.reduce((n, w) => n + w.n, 0);
  const came = rows.filter((r) => r.state === "checked_in").length;
  const base = `/events/${encodeURIComponent(id)}`;

  return (
    <Page>
      <PageHeader title={event.name} summary={[event.date && day(event.date), `${all.toLocaleString()} guests`, came ? `${came} came` : null].filter(Boolean).join(" · ")} />
      <div className="mt-4">
        <Segmented
          value={who ?? ""}
          options={[
            { value: "", label: "Everyone", href: base, count: all },
            ...byWho.map((w) => ({ value: w.who ?? "", label: w.who ?? "Unknown", href: w.who ? `${base}?who=${w.who}` : base, count: w.n })).filter((o) => o.value),
          ]}
        />
      </div>
      <div className="mt-4">
        <SimplePeople rows={rows.map((r) => ({ ...r, aside: STATE[r.state ?? ""] ?? r.state ?? "" }))} />
      </div>
    </Page>
  );
}
