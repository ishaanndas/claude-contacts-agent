"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { campaignUrl, statusLabel } from "@/lib/constants";

type Item = { key: string; group: string; label: string; sub?: string; run: () => void };
type Results = {
  people: { id: number; full_name: string; title: string | null; company: string | null; email: string | null; status: string }[];
  campaigns: { id: string; name: string; leads: number; status: number }[];
  events: { id: string; name: string; date: string | null; guests: number }[];
  clients: { id: number; name: string }[];
  searches: { id: number; title: string; count: number }[];
};

const PAGES = [
  { label: "Follow up", href: "/follow-up" },
  { label: "Waiting on you", href: "/?view=waiting" },
  { label: "Replied", href: "/?view=replied" },
  { label: "All people", href: "/?view=all" },
  { label: "LinkedIn connections", href: "/?view=connections" },
  { label: "Starred", href: "/?view=starred" },
  { label: "Campaigns", href: "/campaigns" },
  { label: "Clients", href: "/clients" },
  { label: "Events", href: "/events" },
  { label: "Event regulars", href: "/events?view=regulars" },
  { label: "Searches", href: "/searches" },
  { label: "Connections", href: "/settings" },
];

export function openPalette() {
  window.dispatchEvent(new Event("palette:open"));
}

export function CommandPalette({ onSync, onTheme }: { onSync: () => void; onTheme: (t: "light" | "dark" | "system") => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [res, setRes] = useState<Results | null>(null);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const close = useCallback(() => (setOpen(false), setQ(""), setRes(null), setActive(0)), []);
  const go = useCallback((href: string) => (close(), router.push(href)), [close, router]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") (e.preventDefault(), setOpen((o) => !o));
      else if (e.key === "/" && !open && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) (e.preventDefault(), setOpen(true));
    };
    const show = () => setOpen(true);
    window.addEventListener("keydown", key);
    window.addEventListener("palette:open", show);
    return () => (window.removeEventListener("keydown", key), window.removeEventListener("palette:open", show));
  }, [open]);

  useEffect(() => {
    if (open) setTimeout(() => input.current?.focus(), 0);
  }, [open]);

  useEffect(() => {
    if (q.trim().length < 2) return setRes(null);
    const c = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: c.signal })
        .then((r) => r.json())
        .then((j) => (setRes(j), setActive(0)))
        .catch(() => {});
    }, 120);
    return () => (clearTimeout(t), c.abort());
  }, [q]);

  const items = useMemo<Item[]>(() => {
    const s = q.trim().toLowerCase();
    const out: Item[] = [];
    if (res) {
      for (const p of res.people)
        out.push({ key: `p${p.id}`, group: "People", label: p.full_name, sub: [p.title, p.company, statusLabel(p.status)].filter(Boolean).join(" · "), run: () => go(`/?view=all&q=${encodeURIComponent(p.full_name)}&open=${p.id}`) });
      if (res.people.length) out.push({ key: "pall", group: "People", label: `All people matching “${q.trim()}”`, run: () => go(`/?view=all&q=${encodeURIComponent(q.trim())}`) });
      for (const c of res.campaigns)
        out.push({ key: `c${c.id}`, group: "Campaigns", label: c.name, sub: `${c.leads.toLocaleString()} leads${c.status === 1 ? " · active" : ""}`, run: () => go(`/?view=campaigns&campaign=${c.id}`) });
      for (const c of res.campaigns.slice(0, 2))
        out.push({ key: `ci${c.id}`, group: "Campaigns", label: `Open “${c.name}” in Instantly`, run: () => (close(), window.open(campaignUrl(c.id), "_blank")) });
      for (const e of res.events) out.push({ key: `e${e.id}`, group: "Events", label: e.name, sub: [e.date, `${e.guests} guests`].filter(Boolean).join(" · "), run: () => go(`/events/${encodeURIComponent(e.id)}`) });
      for (const c of res.clients) out.push({ key: `cl${c.id}`, group: "Clients", label: c.name, run: () => go(`/clients#client-${c.id}`) });
      for (const x of res.searches) out.push({ key: `s${x.id}`, group: "Searches", label: x.title, sub: `${x.count} found`, run: () => go(`/searches/${x.id}`) });
    }
    for (const p of PAGES) if (!s || p.label.toLowerCase().includes(s)) out.push({ key: `g${p.href}`, group: "Go to", label: p.label, run: () => go(p.href) });
    const actions: Item[] = [
      { key: "a-sync", group: "Actions", label: "Sync Instantly and Gmail", run: () => (close(), onSync()) },
      { key: "a-light", group: "Actions", label: "Light theme", run: () => (close(), onTheme("light")) },
      { key: "a-dark", group: "Actions", label: "Dark theme", run: () => (close(), onTheme("dark")) },
      { key: "a-system", group: "Actions", label: "Match system theme", run: () => (close(), onTheme("system")) },
    ];
    for (const a of actions) if (!s || a.label.toLowerCase().includes(s) || "theme sync".includes(s)) out.push(a);
    if (s.length > 2) out.push({ key: "a-apollo", group: "Actions", label: `Search Apollo for “${q.trim()}”`, sub: "Free search, opens in Searches", run: () => go(`/searches?apollo=${encodeURIComponent(q.trim())}`) });
    return out;
  }, [res, q, go, close, onSync, onTheme]);

  useEffect(() => {
    list.current?.querySelector(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!open) return null;

  let lastGroup = "";
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-overlay px-4 pt-[12vh]" onMouseDown={close}>
      <div role="dialog" aria-label="Search everything" className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-surface shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-border px-4">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0 text-dim" aria-hidden>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") close();
              if (e.key === "ArrowDown") (e.preventDefault(), setActive((a) => Math.min(a + 1, items.length - 1)));
              if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => Math.max(a - 1, 0)));
              if (e.key === "Enter") (e.preventDefault(), items[active]?.run());
            }}
            placeholder="Search people, companies, campaigns, events, clients…"
            className="h-12 min-w-0 flex-1 bg-transparent text-[15px] text-ink placeholder:text-dim focus:outline-none"
          />
          <kbd className="rounded border border-border px-1.5 py-0.5 text-[10px] text-dim">esc</kbd>
        </div>
        <div ref={list} className="max-h-[60vh] overflow-y-auto py-1">
          {items.length === 0 && <p className="px-4 py-6 text-center text-sm text-muted">Nothing found.</p>}
          {items.map((it, i) => {
            const head = it.group !== lastGroup;
            lastGroup = it.group;
            return (
              <div key={it.key}>
                {head && <div className="px-4 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-dim">{it.group}</div>}
                <button
                  type="button"
                  data-idx={i}
                  onMouseMove={() => setActive(i)}
                  onClick={it.run}
                  className={`flex w-full min-w-0 items-baseline gap-3 px-4 py-2 text-left ${i === active ? "bg-primary-soft" : ""}`}>
                  <span className="min-w-0 truncate text-sm font-medium text-ink">{it.label}</span>
                  {it.sub && <span className="min-w-0 flex-1 truncate text-xs text-muted">{it.sub}</span>}
                </button>
              </div>
            );
          })}
        </div>
        <div className="flex gap-4 border-t border-border px-4 py-2 text-[11px] text-dim">
          <span>↑↓ to move</span>
          <span>↵ to open</span>
          <span>⌘K anywhere</span>
        </div>
      </div>
    </div>
  );
}
