import { notFound } from "next/navigation";
import { Page, PageHeader } from "@/components/Page";
import { SearchResults } from "@/components/SearchResults";
import { searchDetail } from "@/lib/queries";
import { ago } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function SearchPage({ params }: PageProps<"/searches/[id]">) {
  const d = searchDetail(Number((await params).id));
  if (!d) notFound();
  const p = d.search.params ? JSON.parse(d.search.params) : {};
  return (
    <Page>
      <PageHeader
        title={d.search.title}
        summary={`${d.results.length} shown of ${Number(p.total ?? d.results.length).toLocaleString()} in Apollo · ${d.search.created_by ?? ""} · ${ago(d.search.created_at)}`}
      />
      <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
        {[
          ...(p.titles ?? []).map((t: string) => `Role: ${t}`),
          ...(p.locations ?? []).map((t: string) => `Area: ${t}`),
          ...(p.industries ?? []).map((t: string) => `Industry: ${t}`),
          ...(p.sizes?.length ? [`Company size: ${p.sizes.map((x: string) => x.replace(",", " to ")).join(", ")} people`] : []),
          ...(p.keywords ? [`Keywords: ${p.keywords}`] : []),
          ...(p.widened ? [`Matched on ${p.widened}`] : []),
        ].map((c) => (
          <span key={c} className="rounded-full border border-border px-2 py-0.5 text-muted">
            {c}
          </span>
        ))}
      </div>
      <div className="mt-4">
        <SearchResults searchId={d.search.id} results={d.results} total={Number(p.total ?? d.results.length)} />
      </div>
    </Page>
  );
}
