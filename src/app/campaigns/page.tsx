import Link from "next/link";
import { Page, PageHeader, GroupLabel } from "@/components/Page";
import { campaignStats, mailboxesByDomain } from "@/lib/queries";
import { campaignUrl } from "@/lib/constants";

export const dynamic = "force-dynamic";

// Instantly status: 1 active, 2 paused, 3 completed, 0 draft, -1/-2 problems.
const STATE: Record<number, string> = { 0: "Drafts", 1: "Active", 2: "Paused", 3: "Completed" };

export default function CampaignsPage() {
  const all = campaignStats().filter((c) => c.leads > 0 || c.status === 1 || c.status === 0);
  const groups = [1, 0, 2, 3].map((s) => ({ s, list: all.filter((c) => c.status === s) })).filter((g) => g.list.length);
  const active = all.filter((c) => c.status === 1);
  return (
    <Page>
      <PageHeader
        title="Campaigns"
        summary={`${active.length} active · ${active.reduce((n, c) => n + (c.daily_cap ?? 0), 0).toLocaleString()} sends a day · ${all.reduce((n, c) => n + c.leads, 0).toLocaleString()} leads`}
      />
      <div className="mt-6 flex flex-col gap-6">
        {groups.map((g) => (
          <section key={g.s}>
            <GroupLabel aside={`${g.list.length}`}>{STATE[g.s] ?? "Other"}</GroupLabel>
            <ul className="overflow-hidden rounded-xl border border-border bg-surface">
              {g.list.map((c) => {
                const rate = c.leads ? Math.round(((c.replied ?? 0) / c.leads) * 1000) / 10 : 0;
                return (
                  <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border-soft px-4 py-3 last:border-0">
                    <Link href={`/?view=campaigns&campaign=${c.id}`} className="min-w-0 flex-1 basis-64">
                      <div className="truncate text-sm font-semibold text-ink hover:underline">{c.name}</div>
                      <div className="text-xs text-muted">
                        {c.leads.toLocaleString()} leads
                        {c.status === 1 ? ` · ${c.mailboxes} mailboxes · ${c.daily_cap ?? 0}/day` : ""}
                      </div>
                    </Link>
                    <span className="w-28 text-xs tabular-nums text-ink">
                      {(c.replied ?? 0).toLocaleString()} replied <span className="text-dim">{rate ? `${rate}%` : ""}</span>
                    </span>
                    <span className="w-24 text-xs tabular-nums text-muted">{(c.bounced ?? 0).toLocaleString()} bounced</span>
                    <a href={campaignUrl(c.id)} target="_blank" rel="noreferrer" className="text-xs font-semibold text-primary hover:underline">
                      Instantly ↗
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <Mailboxes />
      </div>
    </Page>
  );
}

// Instantly account status: 1 active, 2 paused, negative = connection or sending error.
function Mailboxes() {
  const domains = mailboxesByDomain();
  const all = domains.flatMap((d) => d.boxes);
  if (!all.length) return null;
  const idle = all.filter((b) => !b.campaignNames.length).length;
  const bad = all.filter((b) => (b.status ?? 1) < 0).length;
  return (
    <section>
      <GroupLabel aside={`${all.length} inboxes · ${domains.length} domains · ${idle} not in a campaign${bad ? ` · ${bad} with errors` : ""}`}>Mailboxes</GroupLabel>
      <ul className="overflow-hidden rounded-xl border border-border bg-surface">
        {domains.map((d) => (
          <li key={d.domain} className="border-b border-border-soft px-4 py-2.5 last:border-0">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-sm font-semibold text-ink">{d.domain}</span>
              <span className="text-xs text-muted">{d.boxes.length} inboxes · {d.boxes.reduce((n, b) => n + (b.daily_limit ?? 0), 0)}/day</span>
            </div>
            <ul className="mt-1 flex flex-col gap-0.5">
              {d.boxes.map((b) => (
                <li key={b.email} className="flex flex-wrap items-baseline gap-x-3 text-xs">
                  <span className="min-w-0 flex-1 truncate text-ink">{b.email}</span>
                  <span className={(b.status ?? 1) < 0 ? "text-destructive" : (b.status ?? 1) === 2 ? "text-warning" : "text-dim"}>
                    {(b.status ?? 1) < 0 ? "error" : (b.status ?? 1) === 2 ? "paused" : "active"}
                  </span>
                  <span className="w-20 text-dim">warmup {b.warmup_score ?? "n/a"}</span>
                  <span className="w-14 text-dim">{b.daily_limit ?? 0}/day</span>
                  <span className="w-56 truncate text-muted" title={b.campaignNames.join(", ")}>
                    {b.campaignNames[0] ?? "not in a campaign"}
                    {b.campaignNames.length > 1 ? ` +${b.campaignNames.length - 1}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
