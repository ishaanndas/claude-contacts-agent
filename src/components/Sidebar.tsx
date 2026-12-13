"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ago } from "@/lib/format";
import { WORKSPACES } from "@/lib/workspaces-meta";
import { Logo } from "./Logo";
import { CommandPalette, openPalette } from "./CommandPalette";

type Theme = "light" | "dark" | "system";

const I = {
  inbox: "M4 13h4l2 3h4l2-3h4M5 5h14l1 8v6H4v-6z",
  tag: "M3 12V4h8l10 10-8 8zM7.5 7.5h.01",
  reply: "M10 9V5l-7 7 7 7v-4c5 0 8 1.5 11 5-1-6-4-11-11-11z",
  people: "M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM22 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8",
  link: "M4 4h16v16H4zM8 10v6M8 7v.01M12 16v-3.5a2 2 0 0 1 4 0V16M12 10v6",
  send: "M22 2 11 13M22 2l-7 20-4-9-9-4z",
  brief: "M3 7h18v12H3zM8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
  cal: "M4 5h16v15H4zM4 10h16M9 3v4M15 3v4",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.5-3.5",
  plug: "M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4",
  bell: "M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0",
  star: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z",
  today: "M9 11l3 3 8-8M20 12v7H4V5h11",
  doc: "M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7",
  tasks: "M4 6l1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17M11 6h9M11 12h9M11 18h9",
};
function Icon({ d }: { d: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      <path d={d} />
    </svg>
  );
}

export function Sidebar({
  counts,
  syncedAt,
  theme: initialTheme,
  account,
  ws,
}: {
  counts: { ready?: number; follow: number; waiting: number; replied: number; all: number; campaigns: number; tags?: { id: string; label: string; n: number }[] };
  ws?: Record<string, { total?: number; people?: number; actions?: number } | undefined>;
  syncedAt: string | null;
  theme: Theme;
  account?: React.ReactNode;
}) {
  const path = usePathname();
  const sp = useSearchParams();
  const router = useRouter();
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  const [drawer, setDrawer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => setDrawer(false), [path, sp]);

  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    document.cookie = `theme=${t}; Path=/; Max-Age=31536000; SameSite=Lax`;
    if (t === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", t);
  }, []);

  const sync = useCallback(async () => {
    setBusy(true);
    setMsg("Syncing…");
    try {
      const r = await fetch("/api/sync", { method: "POST" }).then((r) => r.json());
      setMsg(r.ok ? `${r.replies} replies · ${r.statusChanges} statuses · ${r.gmail ?? 0} emails` : "Sync failed");
      router.refresh();
    } catch {
      setMsg("Sync failed");
    } finally {
      setBusy(false);
      setTimeout(() => setMsg(null), 8000);
    }
  }, [router]);

  const view = path === "/" ? sp.get("view") || "waiting" : null;
  // Which workspace the page belongs to. TechBrig is everything outside /w/<id>.
  const inWs = /^\/w\/([^/]+)/.exec(path)?.[1] ?? null;
  const meta = WORKSPACES.find((w) => w.id === inWs);
  const wc = inWs ? ws?.[inWs] : undefined;
  const wsNav = inWs && meta
    ? [
        { href: `/w/${inWs}`, label: "Today", icon: I.today, count: wc?.total, on: path === `/w/${inWs}`, tone: wc?.total ? "text-warning" : "" },
        ...(meta.actions ? [{ href: `/w/${inWs}/actions`, label: "Action items", icon: I.tasks, count: wc?.actions, tone: wc?.actions ? "text-warning" : "" }] : []),
        { href: `/w/${inWs}/people`, label: meta.people, icon: I.people, count: wc?.people },
        { href: `/w/${inWs}/projects`, label: meta.docs, icon: I.doc },
      ]
    : [];
  const nav = [
    { href: "/ready", label: "Ready to send", icon: I.send, count: counts.ready, on: path.startsWith("/ready"), tone: counts.ready ? "text-warning" : "" },
    { href: "/actions", label: "Action items", icon: I.tasks, count: ws?.techbrig?.actions, tone: ws?.techbrig?.actions ? "text-warning" : "" },
    { href: "/follow-up", label: "Follow up", icon: I.bell, count: counts.follow, on: path.startsWith("/follow-up"), tone: counts.follow ? "text-warning" : "" },
    { href: "/?view=waiting", label: "Waiting on you", icon: I.inbox, count: counts.waiting, on: view === "waiting", tone: counts.waiting ? "text-warning" : "" },
    { href: "/?view=replied", label: "Replied", icon: I.reply, count: counts.replied, on: view === "replied" },
    { href: "/?view=all", label: "All people", icon: I.people, count: counts.all, on: !!view && !sp.get("tag") && !["waiting", "replied", "connections", "starred"].includes(view) },
    { href: "/?view=connections", label: "LinkedIn", icon: I.link, on: view === "connections" },
    { href: "/?view=starred", label: "Starred", icon: I.star, on: view === "starred" },
  ];
  const nav2 = [
    { href: "/campaigns", label: "Campaigns", icon: I.send, count: counts.campaigns },
    { href: "/clients", label: "Clients", icon: I.brief },
    { href: "/events", label: "Events", icon: I.cal },
    { href: "/searches", label: "Searches", icon: I.search },
  ];

  const link = (n: { href: string; label: string; icon: string; count?: number; on?: boolean; tone?: string }) => {
    const on = n.on ?? path.startsWith(n.href);
    return (
      <Link
        key={n.href}
        href={n.href}
        className={`flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] font-medium transition ${on ? "bg-primary-soft text-ink" : "text-muted hover:bg-surface-hover hover:text-ink"}`}>
        <span className={on ? "text-primary" : ""}>
          <Icon d={n.icon} />
        </span>
        <span className="min-w-0 flex-1 truncate">{n.label}</span>
        {n.count != null && <span className={`text-[11px] tabular-nums ${n.tone || "text-dim"}`}>{n.count.toLocaleString()}</span>}
      </Link>
    );
  };

  const body = (
    <div className="flex h-full flex-col gap-4 overflow-y-auto px-3 pb-4 pt-4">
      <div className="flex items-center gap-2 px-2.5">
        <Logo className="h-5 w-auto text-ink" />
        <span className="mt-0.5 font-serif text-lg leading-none text-muted">contacts</span>
      </div>

      <button
        type="button"
        onClick={openPalette}
        className="flex items-center gap-2 rounded-md border border-border bg-canvas px-2.5 py-1.5 text-left text-[13px] text-dim hover:border-primary hover:text-muted">
        <Icon d={I.search} />
        <span className="flex-1">Search everything</span>
        <kbd className="rounded border border-border px-1 text-[10px]">⌘K</kbd>
      </button>

      <div className="flex rounded-md border border-border p-0.5 text-[12px]" role="tablist" aria-label="Workspace">
        {WORKSPACES.map((w) => ({ id: w.id === "techbrig" ? null : w.id, label: w.label, href: w.home, n: w.id === "techbrig" ? counts.ready : ws?.[w.id]?.total })).map((w) => (
          <Link
            key={w.label}
            href={w.href}
            role="tab"
            aria-selected={inWs === w.id}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded px-2 py-1 font-semibold ${inWs === w.id ? "bg-surface-hover text-ink" : "text-dim hover:text-ink"}`}>
            {w.label}
            {!!w.n && inWs !== w.id && <span className="text-[10px] tabular-nums text-warning">{w.n}</span>}
          </Link>
        ))}
      </div>

      {inWs ? (
        <nav className="flex flex-col gap-0.5">
          <div className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-dim">{meta?.heading}</div>
          {wsNav.map(link)}
        </nav>
      ) : (
      <>
      <nav className="flex flex-col gap-0.5">
        <div className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-dim">People</div>
        {nav.map(link)}
      </nav>
      {(counts.tags ?? []).some((t) => t.n > 0) && (
        <nav className="flex flex-col gap-0.5">
          <div className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-dim">Industries</div>
          {(counts.tags ?? []).filter((t) => t.n > 0).map((t) => link({ href: `/?view=all&tag=${t.id}`, label: t.label, icon: I.tag, count: t.n, on: path === "/" && sp.get("tag") === t.id }))}
        </nav>
      )}
      <nav className="flex flex-col gap-0.5">
        <div className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-dim">Work</div>
        {nav2.map(link)}
      </nav>
      </>
      )}

      <div className="mt-auto flex flex-col gap-3">
        {link({ href: "/settings", label: "Connections", icon: I.plug })}
        <div className="flex items-center gap-2 px-2.5">
          <button type="button" onClick={sync} disabled={busy} className="rounded-md border border-border px-2.5 py-1 text-xs font-semibold text-ink hover:bg-surface-hover disabled:opacity-50">
            {busy ? "Syncing…" : "Sync"}
          </button>
          <span className="min-w-0 truncate text-[11px] text-dim">{msg ?? (syncedAt ? `Synced ${ago(syncedAt)}` : "Not synced")}</span>
        </div>
        <div className="flex items-center justify-between gap-2 px-2.5">
          <div className="flex rounded-md border border-border p-0.5 text-[11px]" role="radiogroup" aria-label="Theme">
            {(["light", "dark", "system"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={theme === t}
                onClick={() => setTheme(t)}
                className={`rounded px-2 py-0.5 font-semibold capitalize ${theme === t ? "bg-surface-hover text-ink" : "text-dim hover:text-ink"}`}>
                {t === "system" ? "Auto" : t}
              </button>
            ))}
          </div>
          {account}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 border-r border-border bg-surface md:block">{body}</aside>

      <div className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b border-border bg-surface px-4 md:hidden">
        <button type="button" aria-label="Menu" onClick={() => setDrawer(true)} className="-ml-1 rounded p-1.5 text-ink hover:bg-surface-hover">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
        <Logo className="h-4 w-auto text-ink" />
        <button type="button" aria-label="Search" onClick={openPalette} className="ml-auto rounded p-1.5 text-ink hover:bg-surface-hover">
          <Icon d={I.search} />
        </button>
      </div>
      {drawer && (
        <div className="fixed inset-0 z-40 bg-overlay md:hidden" onClick={() => setDrawer(false)}>
          <aside className="h-full w-72 max-w-[85vw] border-r border-border bg-surface" onClick={(e) => e.stopPropagation()}>
            {body}
          </aside>
        </div>
      )}

      <CommandPalette onSync={sync} onTheme={setTheme} />
    </>
  );
}
