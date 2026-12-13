import { notFound } from "next/navigation";
import { Page, PageHeader } from "@/components/Page";
import { Segmented } from "@/components/Segmented";
import { WsDoneList, WsToday } from "@/components/WsToday";
import { getDb } from "@/lib/db";
import { isWorkspace, KINDS, MAILBOX, PROJECTS, WORKSPACES, wsToday } from "@/lib/workspace";

export const dynamic = "force-dynamic";

// A workspace's daily list: who is waiting on Ishaan, what he owes, who he is waiting on,
// and whose adoption check-in is due. Filled by the daily run; nothing here sends.
export default async function WorkspaceToday({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws } = await params;
  if (!isWorkspace(ws)) notFound();
  const sp = await searchParams;
  const projects = PROJECTS[ws] ?? [];
  const project = projects.find((p) => p.id === sp.project && p.id !== "all")?.id;
  const db = getDb();
  const { items, snoozed, done } = wsToday(db, ws, project);
  const all = project ? wsToday(db, ws).items : items;
  const n = (k: string) => items.filter((i) => i.kind === k).length;
  const label = WORKSPACES.find((w) => w.id === ws)!.label;
  const summary = items.length
    ? KINDS.map((k) => (n(k.id) ? `${n(k.id)} ${k.label.toLowerCase()}` : null)).filter(Boolean).join(" · ")
    : "All clear";
  const prepared = (db.prepare("select value from app_state where key = ?").get(`ws_prepared_${ws}`) as { value: string } | undefined)?.value;

  return (
    <Page>
      <PageHeader title={`${label} · Today`} summary={`${summary}${prepared ? ` · prepared ${new Date(prepared).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}`} />
      <div className="mb-6 mt-4">
        <Segmented
          value={project ?? "all"}
          options={[
            { value: "all", label: "All projects", href: `/w/${ws}`, count: all.length },
            ...projects.filter((p) => p.id !== "all").map((p) => ({ value: p.id, label: p.label, href: `/w/${ws}?project=${p.id}`, count: all.filter((i) => i.project === p.id || i.project === "all").length })),
          ]}
        />
      </div>
      <WsToday ws={ws} mailbox={MAILBOX[ws] ?? ""} items={items} groups={KINDS.map((k) => ({ ...k }))} projects={Object.fromEntries(projects.map((p) => [p.id, p.label]))} />
      <WsDoneList ws={ws} items={snoozed} label="Snoozed" />
      <WsDoneList ws={ws} items={done} label="Done this week" />
    </Page>
  );
}
