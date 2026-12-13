"use client";

import { useState } from "react";

export function CopyField({ label, value }: { label: string; value: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="min-w-0">
      <div className="mb-1 text-xs font-semibold text-muted">{label}</div>
      <div className="flex min-w-0 items-center gap-2">
        <code className="min-w-0 flex-1 select-all truncate rounded-md border border-border bg-canvas px-2.5 py-1.5 text-xs text-ink">{value}</code>
        <button
          type="button"
          onClick={() => navigator.clipboard.writeText(value).then(() => (setDone(true), setTimeout(() => setDone(false), 1500))).catch(() => {})}
          className="shrink-0 rounded-md border border-border px-2.5 py-1.5 text-xs font-semibold text-ink hover:bg-surface-hover">
          {done ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}
