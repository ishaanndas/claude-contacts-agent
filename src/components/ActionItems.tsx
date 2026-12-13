"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Meeting, MeetingAction } from "@/lib/meetings";
import { day } from "@/lib/format";
import { Card } from "./Page";

type Call = Meeting & { actions: MeetingAction[] };

// Calls newest first, each with its action items. Ticking an item files it under Done.
export function ActionItems({ ws, calls, tools, projects, empty }: { ws: string; calls: Call[]; tools: Record<string, string>; projects: Record<string, string>; empty: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<number | null>(null);
  const set = async (id: number, status: string) => {
    setBusy(id);
    await fetch(`/api/actions/${ws}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [id], status }) });
    setBusy(null);
    router.refresh();
  };
  if (!calls.length) return <Card className="px-5 py-8 text-center text-sm text-muted">{empty}</Card>;
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="flex flex-col gap-3">
      {calls.map((m) => (
        <Card key={m.id} className="px-4 py-3">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <div className="min-w-0 flex-1 text-sm font-semibold text-ink">{m.title}</div>
            <span className="text-xs tabular-nums text-dim">
              {m.held_at ? day(m.held_at) : ""}
              {m.tool ? ` · ${tools[m.tool] ?? m.tool}` : ""}
              {m.project && projects[m.project] ? ` · ${projects[m.project]}` : ""}
            </span>
            {m.link && (
              <a href={m.link} target="_blank" rel="noreferrer" className="text-xs font-semibold text-primary hover:underline">
                Open recap
              </a>
            )}
          </div>
          {m.attendees && <div className="text-xs text-muted">{m.attendees}</div>}
          {m.summary && (
            <details className="mt-1">
              <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-dim">Summary</summary>
              <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed text-muted">{m.summary}</p>
            </details>
          )}
          <ul className="mt-2 flex flex-col gap-1">
            {m.actions.map((a) => {
              const open = a.status === "open";
              const late = open && a.due && a.due < today;
              return (
                <li key={a.id} className="flex items-start gap-2.5 rounded-md px-1 py-1 hover:bg-surface-hover">
                  <input
                    type="checkbox"
                    aria-label={open ? "Mark done" : "Reopen"}
                    checked={!open}
                    disabled={busy === a.id}
                    onChange={() => set(a.id, open ? "done" : "open")}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-primary)]"
                  />
                  <div className="min-w-0 flex-1 text-[13.5px] leading-snug">
                    <span className={open ? "text-ink" : "text-dim line-through"}>{a.text}</span>
                    <span className="ml-2 whitespace-nowrap text-[11px]">
                      <span className={a.mine ? "rounded bg-primary-soft px-1.5 py-0.5 font-semibold text-primary" : "text-muted"}>{a.mine ? "You" : a.owner ?? "Unassigned"}</span>
                      {a.due && <span className={`ml-2 tabular-nums ${late ? "font-semibold text-warning" : "text-dim"}`}>{late ? "due " : ""}{day(a.due)}</span>}
                    </span>
                    {a.note && <div className="text-[11px] text-dim">{a.note}</div>}
                  </div>
                  {open && (
                    <button type="button" disabled={busy === a.id} onClick={() => set(a.id, "dropped")} className="shrink-0 text-[11px] text-dim hover:text-ink">
                      Not mine to do
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      ))}
    </div>
  );
}
