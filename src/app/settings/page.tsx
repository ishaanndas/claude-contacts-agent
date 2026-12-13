import { headers } from "next/headers";
import { Page, PageHeader, GroupLabel, Card, btnPrimary } from "@/components/Page";
import { CopyField } from "@/components/CopyField";
import { DropImport } from "@/components/DropImport";
import { getDb, plain } from "@/lib/db";
import { appState, campaigns } from "@/lib/queries";
import { ago } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const sp = await searchParams;
  const h = await headers();
  const origin = process.env.APP_URL || `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}`;
  const accounts = plain<{ email: string; synced_at: string | null; last_error: string | null }>(getDb().prepare("select email, synced_at, last_error from mail_accounts order by created_at").all());
  const camps = campaigns();
  const mcp = `${origin}/api/mcp${process.env.MCP_TOKEN ? `?key=${process.env.MCP_TOKEN}` : ""}`;
  const synced = appState("instantly_synced_at");

  return (
    <Page>
      <PageHeader title="Connections" summary="Where the timeline comes from, and how Claude reaches the app" />
      {typeof sp.gmail === "string" && <p className="mt-3 rounded-md bg-primary-soft px-3 py-2 text-sm text-ink">{sp.gmail}</p>}

      <section className="mt-6">
        <GroupLabel>Gmail and Calendar</GroupLabel>
        <Card>
          <ul>
            {accounts.map((a) => (
              <li key={a.email} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border-soft px-4 py-3 text-sm last:border-0">
                <span className="font-medium text-ink">{a.email}</span>
                <span className={`text-xs ${a.last_error ? "text-destructive" : "text-muted"}`}>
                  {a.last_error ? `Needs reconnecting · ${a.last_error.slice(0, 80)}` : a.synced_at ? `Synced ${ago(a.synced_at)}` : "First sync running"}
                </span>
              </li>
            ))}
            <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <span className="text-xs text-muted">Read only. Mail is matched to people already here; nobody new is created from it.</span>
              <a href="/api/google/connect?hint=ishaan@techbrig.co" className={btnPrimary}>
                {accounts.length ? "Reconnect or add an inbox" : "Connect Gmail and Calendar"}
              </a>
            </li>
          </ul>
        </Card>
      </section>

      <section className="mt-6">
        <GroupLabel>Instantly</GroupLabel>
        <Card className="px-4 py-3 text-sm text-ink">
          Syncs on its own every 10 minutes (new email) and every 2 hours (all campaigns and leads). {camps.length} campaigns · {camps.filter((c) => c.status === 1).length} active · {synced ? `synced ${ago(synced)}` : "not synced yet"}
        </Card>
      </section>

      <section className="mt-6">
        <GroupLabel aside={appState("files_imported_at") ? `last import ${ago(appState("files_imported_at"))}` : undefined}>LinkedIn and Luma</GroupLabel>
        <Card className="flex flex-col gap-3 px-4 py-4 text-sm text-ink">
          <p className="text-muted">
            Neither has an export API for this, so drop their exports here. LinkedIn: Settings, Data privacy, Get a copy of your data. Luma: Calendar, People, Export, and
            each event&apos;s Guests, Export.
          </p>
          <DropImport />
        </Card>
      </section>

      <section className="mt-6">
        <GroupLabel>Claude</GroupLabel>
        <Card className="flex flex-col gap-3 px-4 py-4 text-sm text-ink">
          <p>
            Add this as a custom connector in Claude (Settings, then Connectors, then Add custom connector). It works on your phone too. For Claude Code, run the
            command below once.
          </p>
          <CopyField label="Connector URL" value={mcp} />
          <CopyField label="Claude Code" value={`claude mcp add --transport http contacts "${mcp}"`} />
          <p className="text-xs text-muted">Anyone with this URL can read and edit your contacts. Keep it private.</p>
        </Card>
      </section>
    </Page>
  );
}
