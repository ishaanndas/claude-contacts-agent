import { notFound } from "next/navigation";
import { ActionItemsPage } from "@/components/ActionItemsPage";
import { isWorkspace, WORKSPACES } from "@/lib/workspace";

export const dynamic = "force-dynamic";

// Action items from the workspace's calls (for Client: recaps in second-inbox@example.com).
export default async function WorkspaceActions({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws } = await params;
  if (!isWorkspace(ws)) notFound();
  const label = WORKSPACES.find((w) => w.id === ws)!.label;
  return <ActionItemsPage ws={ws} title={`${label} · Action items`} base={`/w/${ws}/actions`} sp={await searchParams} />;
}
