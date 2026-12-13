import { ActionItems } from "./ActionItems";
import { Page, PageHeader } from "./Page";
import { Segmented } from "./Segmented";
import { getDb } from "@/lib/db";
import { ago } from "@/lib/format";
import { actionCounts, actionList, type Show, TOOLS } from "@/lib/meetings";
import { PROJECTS } from "@/lib/workspace";

// Shared by /actions (TechBrig) and /w/<ws>/actions.
export function ActionItemsPage({ ws, title, base, sp }: { ws: string; title: string; base: string; sp: Record<string, string | undefined> }) {
  const db = getDb();
  const show: Show = sp.show === "all" || sp.show === "done" ? sp.show : "mine";
  const projects = PROJECTS[ws] ?? [];
  const project = projects.find((p) => p.id === sp.project && p.id !== "all")?.id;
  const calls = actionList(db, ws, show, project);
  const c = actionCounts(db, ws);
  const q = (o: Record<string, string | undefined>) => {
    const u = new URLSearchParams(Object.entries({ show, project, ...o }).filter(([, v]) => v && v !== "mine" && v !== "all-projects") as [string, string][]);
    return `${base}${u.size ? `?${u}` : ""}`;
  };
  const summary = c.calls
    ? `${c.mine} yours · ${c.open} open in all · from ${c.calls} calls${c.last ? ` · latest call ${ago(c.last)}` : ""}`
    : "No calls filed yet";

  return (
    <Page>
      <PageHeader title={title} summary={summary} />
      <div className="mb-6 mt-4 flex flex-wrap gap-3">
        <Segmented
          value={show}
          options={[
            { value: "mine", label: "Yours", href: q({ show: "mine" }), count: c.mine },
            { value: "all", label: "Everyone", href: q({ show: "all" }), count: c.open },
            { value: "done", label: "Done", href: q({ show: "done" }) },
          ]}
        />
        {projects.length > 0 && (
          <Segmented
            value={project ?? "all-projects"}
            options={[{ value: "all-projects", label: "All projects", href: q({ project: undefined }) }, ...projects.filter((p) => p.id !== "all").map((p) => ({ value: p.id, label: p.label, href: q({ project: p.id }) }))]}
          />
        )}
      </div>
      <ActionItems
        ws={ws}
        calls={calls}
        tools={TOOLS}
        projects={Object.fromEntries(projects.map((p) => [p.id, p.label]))}
        empty={show === "mine" ? "Nothing on you from recent calls." : show === "done" ? "Nothing ticked off yet." : "No open action items."}
      />
    </Page>
  );
}
