"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { liUrl } from "@/lib/constants";
import { ago } from "@/lib/format";
import { useOpenPerson } from "./PersonPanel";
import { btn, btnPrimary } from "./Page";

type R = {
  idx: number;
  person_id: number | null;
  known: number;
  match: { id: number; full_name: string } | null;
  data: {
    first_name: string;
    last_name: string;
    title: string | null;
    company: string | null;
    location: string | null;
    has_email?: boolean;
    has_phone?: boolean;
    refreshed?: string | null;
    email?: string;
    linkedin?: string;
  };
};

const liSearch = (r: R["data"]) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent([r.first_name, r.company].filter(Boolean).join(" "))}`;

function Badge({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${ok ? "bg-success-soft text-success" : "bg-surface-hover text-dim"}`}>{children}</span>;
}

export function SearchResults({ searchId, results, total }: { searchId: number; results: R[]; total: number }) {
  const router = useRouter();
  const openPerson = useOpenPerson();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [onlyEmail, setOnlyEmail] = useState(false);
  const [loading, setLoading] = useState(false);

  const shown = results.filter((r) => !onlyEmail || r.data.has_email !== false);
  const open = shown.filter((r) => !r.person_id && !r.match);
  const withEmail = results.filter((r) => r.data.has_email !== false).length;

  async function enrich() {
    setBusy(true);
    const r = await fetch(`/api/searches/${searchId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enrich: [...picked] }) }).then((r) => r.json());
    setBusy(false);
    setConfirm(false);
    setPicked(new Set());
    setMsg(r.ok ? `Added ${r.saved} of ${r.requested} to People` : r.error);
    router.refresh();
  }
  async function more() {
    setLoading(true);
    const r = await fetch(`/api/searches/${searchId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ more: true }) }).then((r) => r.json());
    setLoading(false);
    if (!r.ok) setMsg(r.error);
    router.refresh();
  }

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2 px-1">
        <button type="button" className={btn} onClick={() => setPicked(picked.size === open.length ? new Set() : new Set(open.map((r) => r.idx)))}>
          {picked.size === open.length && open.length ? "Clear" : "Select all"}
        </button>
        <label className="flex items-center gap-1.5 text-xs text-muted">
          <input type="checkbox" checked={onlyEmail} onChange={(e) => setOnlyEmail(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--primary-btn)]" />
          Only people with an email ({withEmail} of {results.length})
        </label>
        {picked.size > 0 && !confirm && (
          <button type="button" className={btnPrimary} onClick={() => setConfirm(true)}>
            Get emails and add {picked.size} to People
          </button>
        )}
        {confirm && (
          <span className="flex flex-wrap items-center gap-2 rounded-md bg-warning-soft px-3 py-1.5 text-xs text-ink">
            Uses {picked.size} Apollo credit{picked.size === 1 ? "" : "s"}.
            <button type="button" className={btnPrimary} onClick={enrich} disabled={busy}>
              {busy ? "Working…" : "Confirm"}
            </button>
            <button type="button" className="text-muted hover:text-ink" onClick={() => setConfirm(false)}>
              Cancel
            </button>
          </span>
        )}
        {msg && <span className="text-xs text-muted">{msg}</span>}
      </div>

      <ul className="overflow-hidden rounded-xl border border-border bg-surface">
        {shown.map((r) => {
          const d = r.data;
          const already = r.person_id ?? r.match?.id ?? null;
          return (
            <li key={r.idx} className="flex items-start gap-3 border-b border-border-soft px-4 py-3 last:border-0">
              <input
                type="checkbox"
                aria-label="Select"
                disabled={Boolean(already)}
                checked={picked.has(r.idx)}
                onChange={(e) => {
                  const n = new Set(picked);
                  if (e.target.checked) n.add(r.idx);
                  else n.delete(r.idx);
                  setPicked(n);
                }}
                className="mt-1 h-3.5 w-3.5 accent-[var(--primary-btn)]"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-sm font-semibold text-ink">
                    {d.first_name} {d.last_name}
                  </span>
                  <span className="truncate text-xs text-muted">{d.title}</span>
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <span className="font-medium text-ink">{d.company ?? "Company unknown"}</span>
                  {d.location && <span className="text-dim">{d.location}</span>}
                  {r.known > 0 && <span className="text-primary">{r.known} at this company in your contacts</span>}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <Badge ok={d.has_email !== false}>{d.has_email !== false ? "Email available" : "No email"}</Badge>
                  <Badge ok={Boolean(d.has_phone)}>{d.has_phone ? "Direct phone" : "No direct phone"}</Badge>
                  {d.refreshed && <span className="text-[10px] text-dim">Apollo updated {ago(d.refreshed)}</span>}
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                {already ? (
                  <button type="button" onClick={() => openPerson(already)} className="text-xs font-semibold text-success hover:underline">
                    {r.person_id ? `In People${d.email ? ` · ${d.email}` : ""}` : `Maybe ${r.match!.full_name}`}
                  </button>
                ) : (
                  <span className="text-xs text-dim">Not added</span>
                )}
                <a href={d.linkedin ? (liUrl(d.linkedin.split("/in/")[1]?.replace(/\/$/, "")) ?? d.linkedin) : liSearch(d)} target="_blank" rel="noreferrer" className="text-[11px] font-semibold text-primary hover:underline">
                  {d.linkedin ? "LinkedIn ↗" : "Find on LinkedIn ↗"}
                </a>
              </div>
            </li>
          );
        })}
      </ul>

      {results.length < total && (
        <div className="mt-3 flex items-center gap-3 px-1 text-xs text-muted">
          <button type="button" className={btn} onClick={more} disabled={loading}>
            {loading ? "Loading…" : "Load 100 more"}
          </button>
          <span className="tabular-nums">
            {results.length.toLocaleString()} of {total.toLocaleString()} loaded · searching is free
          </span>
        </div>
      )}
    </div>
  );
}
