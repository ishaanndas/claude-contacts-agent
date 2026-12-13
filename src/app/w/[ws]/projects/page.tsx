import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, Page, PageHeader } from "@/components/Page";
import { Markdown } from "@/components/Markdown";
import { getDb } from "@/lib/db";
import { ago } from "@/lib/format";
import { isWorkspace, wsDocs, wsMeta } from "@/lib/workspace";

export const dynamic = "force-dynamic";

// The workspace's context: one note per project plus an overview. The same files live in
// claude-brain (workspaces/<ws>/) so any Claude session can read them.
export default async function WorkspaceProjects({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws } = await params;
  if (!isWorkspace(ws)) notFound();
  const sp = await searchParams;
  const docs = wsDocs(getDb(), ws);
  const doc = docs.find((d) => d.slug === sp.doc) ?? docs[0];
  const { label, docs: docsLabel } = wsMeta(ws);

  return (
    <Page>
      <PageHeader title={`${label} · ${docsLabel}`} summary={doc ? `${doc.title} · updated ${ago(doc.updated_at)}` : "No notes yet"} />
      {docs.length > 0 && (
        <div className="mb-5 mt-4 flex flex-wrap gap-1.5">
          {docs.map((d) => (
            <Link
              key={d.slug}
              href={`?doc=${d.slug}`}
              className={`rounded-md border px-3 py-1 text-xs font-semibold ${d.slug === doc?.slug ? "border-primary bg-primary-soft text-ink" : "border-border text-muted hover:text-ink"}`}>
              {d.title}
            </Link>
          ))}
        </div>
      )}
      {doc ? (
        <Card className="px-6 py-5">
          <Markdown text={doc.body} />
        </Card>
      ) : (
        <Card className="px-5 py-8 text-center text-sm text-muted">The daily run loads the project notes here.</Card>
      )}
    </Page>
  );
}
