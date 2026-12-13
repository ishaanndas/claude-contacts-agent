"use client";

import { useEffect, useState } from "react";
import { liUrl } from "@/lib/constants";
import { setPanelOrder, useOpenPerson } from "./PersonPanel";
import { StatusSelect } from "./PeopleList";

type Row = { id: number; full_name: string; title: string | null; company: string | null; email: string | null; linkedin: string | null; who: string | null; status: string; aside?: string };

// A compact list used by Events and Searches; rows open in place like People.
export function SimplePeople({ rows }: { rows: Row[] }) {
  const openPerson = useOpenPerson();
  const [limit, setLimit] = useState(100);
  useEffect(() => setPanelOrder(rows.slice(0, limit).map((r) => r.id)), [rows, limit]);
  if (!rows.length) return <p className="px-3 py-10 text-center text-sm text-muted">Nobody here.</p>;
  return (
    <div>
      <ul className="overflow-hidden rounded-xl border border-border bg-surface">
        {rows.slice(0, limit).map((p) => (
          <li key={p.id} className="border-b border-border-soft last:border-0">
            <div
              role="button"
              tabIndex={0}
              onClick={() => openPerson(p.id)}
              onKeyDown={(e) => e.key === "Enter" && openPerson(p.id)}
              className="flex cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-surface-hover">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-ink">{p.full_name}</div>
                <div className="truncate text-xs text-muted">{[p.who, p.title, p.company].filter(Boolean).join(" · ") || p.email}</div>
              </div>
              {p.aside && <span className="shrink-0 text-xs tabular-nums text-muted">{p.aside}</span>}
              <StatusSelect id={p.id} value={p.status} />
              {p.linkedin ? (
                <a href={liUrl(p.linkedin)!} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="w-5 shrink-0 text-center text-[11px] font-bold text-primary">
                  in
                </a>
              ) : (
                <span className="w-5 shrink-0" />
              )}
            </div>
          </li>
        ))}
      </ul>
      {rows.length > limit && (
        <button type="button" onClick={() => setLimit(limit + 200)} className="mt-3 text-xs font-semibold text-primary">
          Show more ({(rows.length - limit).toLocaleString()} left)
        </button>
      )}
    </div>
  );
}
