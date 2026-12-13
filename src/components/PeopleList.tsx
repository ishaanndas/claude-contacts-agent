"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import type { PersonRow } from "@/lib/queries";
import { liUrl, STATUSES, type Status } from "@/lib/constants";
import { lastContact } from "@/lib/format";
import { setPanelOrder, useOpenPerson } from "./PersonPanel";
import { btn } from "./Page";
import { tagLabel } from "@/lib/tags";
import { ContactLinks } from "./ContactLinks";
import { Avatar } from "./Avatar";

export const STATUS_TONE: Record<string, string> = {
  replied: "text-primary",
  interested: "text-primary",
  meeting: "text-primary",
  client: "text-success",
  bounced: "text-destructive",
  unsubscribed: "text-destructive",
  pass: "text-dim",
  later: "text-warning",
};

export function StatusSelect({ id, value, onChange }: { id: number; value: string; onChange?: (s: Status) => void }) {
  const [v, setV] = useState(value);
  const router = useRouter();
  async function change(s: Status) {
    const prev = v;
    setV(s);
    const ok = await fetch("/api/people", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [id], status: s }) })
      .then((r) => r.ok)
      .catch(() => false);
    if (!ok) setV(prev);
    else (onChange?.(s), router.refresh());
  }
  return (
    <select
      aria-label="Status"
      value={v}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => change(e.target.value as Status)}
      className={`cursor-pointer appearance-none rounded-md bg-transparent py-0.5 pr-1 text-xs font-semibold hover:bg-surface-hover focus:outline-none ${STATUS_TONE[v] ?? "text-ink"}`}>
      {STATUSES.map((s) => (
        <option key={s.id} value={s.id}>
          {s.label}
        </option>
      ))}
    </select>
  );
}

function CampaignChip({ raw }: { raw: string | null }) {
  if (!raw) return <span className="text-xs text-dim">No campaign</span>;
  const list = raw.split(";;").map((x) => {
    const [name, state] = x.split("|");
    return { name, state };
  });
  const first = list[0];
  return (
    <span className="block min-w-0 truncate text-xs text-ink" title={list.map((c) => `${c.name} (${c.state})`).join("\n")}>
      {first.name}
      <span className="text-muted"> · {first.state}</span>
      {list.length > 1 && <span className="text-dim"> +{list.length - 1}</span>}
    </span>
  );
}

export function PeopleList({ rows, total, shown }: { rows: PersonRow[]; total: number; shown: number }) {
  const openPerson = useOpenPerson();
  const sp0 = useSearchParams();
  const open = Number(sp0.get("open")) || null;
  useEffect(() => setPanelOrder(rows.map((r) => r.id)), [rows]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();

  const more = () => {
    const n = new URLSearchParams(sp.toString());
    n.set("more", String(Math.round(shown / 50) + 1));
    router.replace(`${path}?${n}`, { scroll: false });
  };

  async function bulk(status: Status) {
    await fetch("/api/people", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [...picked], status }) });
    setPicked(new Set());
    router.refresh();
  }

  if (!rows.length) return <p className="px-3 py-10 text-center text-sm text-muted">Nobody here.</p>;

  return (
    <div>
      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="hidden grid-cols-[28px_minmax(0,2.2fr)_minmax(0,1.6fr)_minmax(0,1.1fr)_110px_32px] items-center gap-3 border-b border-border-soft px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted md:grid">
          <span />
          <span>Person</span>
          <span>Campaign</span>
          <span>Last contact</span>
          <span>Status</span>
          <span />
        </div>
        {rows.map((p) => {
          const lc = lastContact(p);
          const isOpen = open === p.id;
          return (
            <div key={p.id} className="border-b border-border-soft last:border-0">
              <div
                role="button"
                tabIndex={0}
                onClick={() => openPerson(p.id)}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), openPerson(p.id))}
                className={`grid cursor-pointer grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2.5 transition hover:bg-surface-hover md:grid-cols-[28px_minmax(0,2.2fr)_minmax(0,1.6fr)_minmax(0,1.1fr)_110px_32px] ${isOpen ? "bg-primary-soft" : ""}`}>
                <input
                  type="checkbox"
                  aria-label={`Select ${p.full_name}`}
                  checked={picked.has(p.id)}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const n = new Set(picked);
                    if (e.target.checked) n.add(p.id);
                    else n.delete(p.id);
                    setPicked(n);
                  }}
                  className="h-3.5 w-3.5 accent-[var(--primary-btn)]"
                />
                <div className="flex min-w-0 items-start gap-2.5">
                  <Avatar name={p.full_name} url={p.photo_url} size={34} />
                  <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-semibold text-ink">
                    {p.starred ? <span className="mr-1 text-warning">★</span> : null}
                    {p.full_name}
                    {p.client_name && <span className="ml-2 text-xs font-medium text-success">{p.client_name}</span>}
                  </div>
                  <div className="truncate text-xs text-muted">{[p.title, p.company].filter(Boolean).join(" · ")}</div>
                  <ContactLinks name={p.full_name} company={p.company} email={p.email} linkedin={p.linkedin} website={p.website} />
                  {p.tags && (
                    <div className="mt-0.5 flex flex-wrap gap-1">
                      {p.tags.split(",").map((t) => (
                        <span key={t} className="rounded-full bg-surface-hover px-1.5 py-px text-[10px] font-medium text-muted">
                          {tagLabel(t)}
                        </span>
                      ))}
                    </div>
                  )}
                  </div>
                </div>
                <div className="col-start-2 row-start-2 min-w-0 md:col-start-auto md:row-start-auto">
                  <CampaignChip raw={p.campaigns} />
                </div>
                <div className="col-start-2 row-start-3 min-w-0 text-xs md:col-start-auto md:row-start-auto">
                  {lc ? (
                    <span className={lc.waiting ? "font-semibold text-warning" : "text-ink"}>
                      {lc.text}
                      <span className="font-normal text-muted"> · {lc.sub}</span>
                    </span>
                  ) : (
                    <span className="text-dim">Never</span>
                  )}
                </div>
                <div className="col-start-3 row-start-1 md:col-start-auto md:row-start-auto">
                  <StatusSelect id={p.id} value={p.status} />
                </div>
                <div className="hidden md:block" />
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex items-center justify-between px-1 text-xs text-muted">
        <span className="tabular-nums">
          Showing {rows.length.toLocaleString()} of {total.toLocaleString()}
        </span>
        {rows.length < total && (
          <button type="button" onClick={more} className={btn}>
            Show more
          </button>
        )}
      </div>
      {picked.size > 0 && (
        <div className="fixed inset-x-0 bottom-4 z-30 mx-auto flex w-fit max-w-[calc(100%-32px)] flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 shadow-lg">
          <span className="text-xs font-semibold text-ink">{picked.size} selected</span>
          <select aria-label="Set status" defaultValue="" onChange={(e) => e.target.value && bulk(e.target.value as Status)} className="rounded-md border border-border bg-surface px-2 py-1 text-xs">
            <option value="">Set status…</option>
            {STATUSES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => setPicked(new Set())} className="text-xs text-muted hover:text-ink">
            Clear
          </button>
        </div>
      )}
    </div>
  );
}

export function PersonLink({ id, name }: { id: number; name: string }) {
  return (
    <Link href={`/?view=all&q=${encodeURIComponent(name)}`} className="hover:underline">
      {name}
    </Link>
  );
}
