import Link from "next/link";
import { Page, PageHeader } from "@/components/Page";
import { NewSearch } from "@/components/NewSearch";
import { searchesList } from "@/lib/queries";
import { ago } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function SearchesPage({ searchParams }: PageProps<"/searches">) {
  const sp = await searchParams;
  const list = searchesList();
  return (
    <Page>
      <PageHeader title="Searches" summary={`${list.length} searches · run here, from a person's Find similar, or by asking Claude`} />
      <div className="mt-4">
        <NewSearch initial={typeof sp.apollo === "string" ? sp.apollo : undefined} />
      </div>
      <ul className="mt-6 overflow-hidden rounded-xl border border-border bg-surface">
        {list.length === 0 && <li className="px-4 py-8 text-center text-sm text-muted">No searches yet.</li>}
        {list.map((s) => (
          <li key={s.id} className="border-b border-border-soft last:border-0">
            <Link href={`/searches/${s.id}`} className="flex items-baseline gap-4 px-4 py-2.5 hover:bg-surface-hover">
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{s.title}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted">
                {s.count} found{s.saved ? ` · ${s.saved} added` : ""}
              </span>
              <span className="w-24 shrink-0 text-right text-xs text-muted">
                {s.created_by === "Claude" ? "Claude · " : ""}
                {ago(s.created_at)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Page>
  );
}
