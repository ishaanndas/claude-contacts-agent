import { Page, PageHeader, GroupLabel } from "@/components/Page";
import { FollowList } from "@/components/FollowList";
import { campaigns, followUps } from "@/lib/queries";
import { PeopleFilters } from "@/components/PeopleFilters";
import { Segmented } from "@/components/Segmented";
import { getDb } from "@/lib/db";
import { tagCounts, TAGS } from "@/lib/tags";

export const dynamic = "force-dynamic";

export default async function FollowUpPage({ searchParams }: PageProps<"/follow-up">) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const { waiting, nudge, upcoming, later } = followUps({ q: one("q"), campaign: one("campaign"), status: one("status"), who: one("who"), tag: one("tag") });
  const camps = campaigns();
  const tc = tagCounts(getDb());
  const tags = TAGS.map((t) => ({ id: t.id, label: t.label, n: tc[t.id] ?? 0 }));
  // Who wrote last: switch between the two lists, keeping the other filters.
  const show = one("show") === "waiting" || one("show") === "nudge" ? one("show")! : "all";
  const href = (v: string) => {
    const n = new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === "string" && e[0] !== "show"));
    if (v !== "all") n.set("show", v);
    return `/follow-up${n.size ? `?${n}` : ""}`;
  };
  return (
    <Page>
      <PageHeader title="Follow up" summary={`${waiting.length} waiting on you · ${nudge.length} to nudge · ${upcoming.length} calls coming up`} />
      <div className="mt-4">
        <Segmented
          value={show}
          options={[
            { value: "all", label: "Everything", href: href("all") },
            { value: "waiting", label: "Waiting on you", href: href("waiting"), count: waiting.length },
            { value: "nudge", label: "No answer since your last message", href: href("nudge"), count: nudge.length },
          ]}
        />
      </div>
      <div className="mt-3">
        <PeopleFilters campaigns={camps.map((c) => ({ id: c.id, name: c.name, leads: c.leads }))} tags={tags} />
      </div>
      {show === "all" && upcoming.length > 0 && (
        <section className="mt-6">
          <GroupLabel aside="soonest first">Calls coming up</GroupLabel>
          <FollowList rows={upcoming} kind="upcoming" empty="" />
        </section>
      )}
      {show !== "nudge" && (
        <section className="mt-6">
          <GroupLabel aside="they wrote last, oldest first">They&apos;re waiting on you</GroupLabel>
          <FollowList rows={waiting} kind="waiting" empty="Nobody is waiting on a reply." />
        </section>
      )}
      {show !== "waiting" && (
        <section className={show === "nudge" ? "mt-6" : "mt-8"}>
          <GroupLabel aside="you wrote last, newest first">No answer since your last message</GroupLabel>
          <FollowList rows={nudge} kind="nudge" empty="No one to nudge right now." />
        </section>
      )}
      {show === "all" && later.length > 0 && (
        <section className="mt-8">
          <GroupLabel aside="they said not now">Reconnect later</GroupLabel>
          <FollowList rows={later} kind="waiting" empty="" />
        </section>
      )}
    </Page>
  );
}
