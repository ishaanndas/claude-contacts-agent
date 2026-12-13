import { Page, PageHeader } from "@/components/Page";
import { PeopleFilters } from "@/components/PeopleFilters";
import { PeopleList } from "@/components/PeopleList";
import { campaigns, listPeople, VIEWS, viewCounts, type View } from "@/lib/queries";
import { getDb } from "@/lib/db";
import { tagCounts, tagLabel, TAGS } from "@/lib/tags";

export const dynamic = "force-dynamic";

export default async function PeoplePage({ searchParams }: PageProps<"/">) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const view = (VIEWS.find((v) => v.id === one("view"))?.id ?? "waiting") as View;
  const f = { q: one("q"), campaign: one("campaign"), status: one("status"), who: one("who"), tag: one("tag") };
  const limit = 50 * Math.max(1, Number(one("more") ?? 1));
  const { rows, total } = listPeople(view, { ...f, limit });
  const counts = viewCounts();
  const camps = campaigns();

  const camp = f.campaign ? camps.find((c) => c.id === f.campaign) : undefined;
  const tc = tagCounts(getDb());
  const tags = TAGS.map((t) => ({ id: t.id, label: t.label, n: tc[t.id] ?? 0 }));

  return (
    <Page wide>
      <PageHeader
        title={camp ? camp.name : f.tag ? tagLabel(f.tag) : VIEWS.find((v) => v.id === view)!.label}
        summary={`${total.toLocaleString()} ${total === 1 ? "person" : "people"}${f.q ? ` matching “${f.q}”` : ""} · ${counts.all.toLocaleString()} in all`}
      />
      <div className="mt-4">
        <PeopleFilters campaigns={camps.map((c) => ({ id: c.id, name: c.name, leads: c.leads }))} tags={tags} />
      </div>
      <div className="mt-4">
        <PeopleList rows={rows} total={total} shown={limit} />
      </div>
    </Page>
  );
}
