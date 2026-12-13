"use client";

import Link from "next/link";

// A view switch whose options are links, so every view has its own URL.
export function Segmented({ value, options }: { value: string; options: { value: string; label: string; href: string; count?: number }[] }) {
  return (
    <div className="flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-border bg-surface p-0.5 text-xs" role="tablist">
      {options.map((o) => (
        <Link
          key={o.value}
          href={o.href}
          role="tab"
          aria-selected={value === o.value}
          className={`flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition ${value === o.value ? "bg-surface-hover text-ink" : "text-muted hover:text-ink"}`}>
          {o.label}
          {o.count != null && <span className="tabular-nums font-medium text-dim">{o.count.toLocaleString()}</span>}
        </Link>
      ))}
    </div>
  );
}
