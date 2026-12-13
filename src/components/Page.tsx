// The one page frame. Every page and view uses the same width and header
// block, so switching between them never moves the content.
export function Page({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return <div className={`mx-auto w-full px-4 pb-24 pt-8 sm:px-6 ${wide ? "max-w-[1300px]" : "max-w-5xl"}`}>{children}</div>;
}

export function PageHeader({ title, summary, actions }: { title: React.ReactNode; summary?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header className="flex min-h-[60px] flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="font-serif text-[32px] font-normal leading-tight tracking-tight text-ink">{title}</h1>
        <p className="mt-1 h-5 truncate text-sm tabular-nums text-muted">{summary}</p>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function GroupLabel({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="mb-1 flex items-center gap-2 px-3 text-xs font-semibold uppercase tracking-wide text-muted">
      <span className="flex items-center gap-2">{children}</span>
      {aside && <span className="ml-auto font-medium normal-case tracking-normal tabular-nums">{aside}</span>}
    </div>
  );
}

export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-border bg-surface ${className}`}>{children}</div>;
}

export const btn = "inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-ink transition hover:bg-surface-hover disabled:opacity-50";
export const btnPrimary = "inline-flex items-center gap-1.5 rounded-md bg-primary-btn px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-primary-btn-hover disabled:opacity-50";
export const input = "rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-ink placeholder:text-dim focus:border-primary focus:outline-none";
