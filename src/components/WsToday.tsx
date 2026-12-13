"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { WsItem } from "@/lib/workspace";
import { ago, day } from "@/lib/format";
import { btn, btnPrimary, Card, GroupLabel } from "./Page";

type Group = { id: string; label: string; hint: string };

async function post(ws: string, body: unknown) {
  const r = await fetch(`/api/ws/${ws}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}

// Gmail opened in the workspace's own account: a new message with the draft filled in.
function composeUrl(mailbox: string, i: WsItem, text: string) {
  const q = new URLSearchParams({ authuser: mailbox, view: "cm", fs: "1" });
  if (i.draft_to) q.set("to", i.draft_to);
  if (i.draft_cc) q.set("cc", i.draft_cc);
  if (i.draft_subject) q.set("su", i.draft_subject);
  if (text) q.set("body", text);
  return `https://mail.google.com/mail/?${q}`;
}

const KIND_TONE: Record<string, string> = {
  reply: "bg-warning-soft text-warning",
  action: "bg-primary-soft text-primary",
  follow_up: "bg-surface-hover text-muted",
  check_in: "bg-success-soft text-success",
};

export function WsToday({ ws, mailbox, items, groups, projects }: { ws: string; mailbox: string; items: WsItem[]; groups: Group[]; projects: Record<string, string> }) {
  const router = useRouter();
  const [texts, setTexts] = useState<Record<number, string>>(() => Object.fromEntries(items.map((i) => [i.id, i.draft ?? ""])));
  const [busy, setBusy] = useState<number | null>(null);
  const [msg, setMsg] = useState<Record<number, string>>({});

  const act = async (i: WsItem, body: Record<string, unknown>, note?: string) => {
    setBusy(i.id);
    const r = await post(ws, body);
    setBusy(null);
    if (!r.ok) return setMsg((m) => ({ ...m, [i.id]: r.error ?? "Failed" }));
    if (note) setMsg((m) => ({ ...m, [i.id]: note }));
    router.refresh();
  };
  // A virtual check-in becomes a real item the first time it is acted on.
  const save = (i: WsItem, extra: Record<string, unknown> = {}) =>
    act(i, { action: "save", item: i.virtual ? { kind: "check_in", project: i.project, person_key: i.person_key, title: i.title, detail: i.detail, draft_to: i.draft_to, channel: "email", draft: texts[i.id], ...extra } : { id: i.id, draft: texts[i.id], ...extra } }, extra.status ? undefined : "Saved");
  const done = (i: WsItem) => (i.virtual ? act(i, { action: "touch", key: i.person_key, what: "Checked in" }) : act(i, { action: "status", ids: [i.id], status: "done" }));
  const snooze = (i: WsItem, days: number) => (i.virtual ? save(i, { status: "snoozed", snooze_until: new Date(Date.now() + days * 864e5).toISOString().slice(0, 10) }) : act(i, { action: "status", ids: [i.id], status: "snoozed", days }));

  if (!items.length) return <Card className="px-5 py-8 text-center text-sm text-muted">Nothing to handle. The daily run adds replies, follow-ups and check-ins here.</Card>;

  return (
    <div className="flex flex-col gap-7">
      {groups.map((g) => {
        const rows = items.filter((i) => i.kind === g.id);
        if (!rows.length) return null;
        return (
          <section key={g.id}>
            <GroupLabel aside={`${rows.length} · ${g.hint}`}>{g.label}</GroupLabel>
            <div className="flex flex-col gap-2">
              {rows.map((i) => {
                const p = i.person;
                const text = texts[i.id] ?? "";
                const late = i.due && i.due < new Date().toISOString().slice(0, 10);
                return (
                  <Card key={i.id} className="px-4 py-3">
                    <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                      <span className={`mt-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${KIND_TONE[i.kind] ?? ""}`}>{projects[i.project ?? ""] ?? i.project ?? "General"}</span>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-ink">{i.title}</div>
                        {p && (
                          <div className="text-xs text-muted">
                            {p.name}
                            {p.role ? ` · ${p.role}` : ""}
                            {p.last_contact_at ? ` · last contact ${ago(p.last_contact_at)}${p.last_contact ? ` (${p.last_contact})` : ""}` : " · no contact logged"}
                          </div>
                        )}
                      </div>
                      {i.due && <span className={`text-xs tabular-nums ${late ? "font-semibold text-warning" : "text-dim"}`}>{late ? "due " : ""}{day(i.due)}</span>}
                    </div>
                    {i.detail && <p className="mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-muted">{i.detail}</p>}
                    {(i.channel === "email" || text) && (
                      <div className="mt-3">
                        <div className="mb-1 flex flex-wrap gap-x-3 text-[11px] text-dim">
                          {i.draft_to && <span>To {i.draft_to}</span>}
                          {i.draft_cc && <span>Cc {i.draft_cc}</span>}
                          {i.draft_subject && <span>Subject: {i.draft_subject}</span>}
                          {i.gmail_draft_id && <span className="font-semibold text-success">Saved in Gmail drafts (edits here do not change it)</span>}
                        </div>
                        <textarea
                          value={text}
                          onChange={(e) => setTexts((t) => ({ ...t, [i.id]: e.target.value }))}
                          rows={Math.min(14, Math.max(3, text.split("\n").length + 1))}
                          placeholder="No draft yet. Write one, or let the daily run draft it."
                          className="w-full resize-y rounded-md border border-border bg-canvas px-3 py-2 text-[13px] leading-relaxed text-ink focus:border-primary focus:outline-none"
                        />
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {text !== (i.draft ?? "") && (
                        <button type="button" className={btnPrimary} disabled={busy === i.id} onClick={() => save(i)}>
                          Save draft
                        </button>
                      )}
                      {text && (
                        <button type="button" className={btn} onClick={() => navigator.clipboard.writeText(text).then(() => setMsg((m) => ({ ...m, [i.id]: "Copied" })))}>
                          Copy
                        </button>
                      )}
                      {i.gmail_draft_id ? (
                        <a href={i.link ?? `https://mail.google.com/mail/?authuser=${encodeURIComponent(mailbox)}#drafts`} target="_blank" rel="noreferrer" className={btnPrimary}>
                          Open Gmail draft
                        </a>
                      ) : (
                        i.link && (
                          <a href={i.link} target="_blank" rel="noreferrer" className={btn}>
                            {i.channel === "teams" ? "Open in Teams" : i.channel === "jira" ? "Open ticket" : "Open thread"}
                          </a>
                        )
                      )}
                      {i.channel === "email" && !i.gmail_draft_id && (
                        <a href={composeUrl(mailbox, i, text)} target="_blank" rel="noreferrer" className={btn}>
                          New Gmail message
                        </a>
                      )}
                      <span className="ml-auto flex flex-wrap gap-2">
                        <button type="button" className={btn} disabled={busy === i.id} onClick={() => snooze(i, 3)}>
                          Snooze 3 days
                        </button>
                        <button type="button" className={btn} disabled={busy === i.id} onClick={() => done(i)}>
                          {i.kind === "check_in" ? "Checked in" : "Done"}
                        </button>
                      </span>
                    </div>
                    {msg[i.id] && <div className="mt-1 text-[11px] text-dim">{msg[i.id]}</div>}
                  </Card>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function WsDoneList({ ws, items, label }: { ws: string; items: WsItem[]; label: string }) {
  const router = useRouter();
  if (!items.length) return null;
  return (
    <details className="mt-8">
      <summary className="cursor-pointer px-3 text-xs font-semibold uppercase tracking-wide text-muted">
        {label} · {items.length}
      </summary>
      <div className="mt-2 flex flex-col gap-1">
        {items.map((i) => (
          <div key={i.id} className="flex items-center gap-3 rounded-md px-3 py-1.5 text-[13px] text-muted hover:bg-surface-hover">
            <span className="min-w-0 flex-1 truncate">{i.title}</span>
            <span className="text-[11px] text-dim">{i.status === "snoozed" ? `until ${day(i.snooze_until)}` : day(i.done_at)}</span>
            <button
              type="button"
              className="text-[11px] font-semibold text-primary"
              onClick={async () => {
                await post(ws, { action: "status", ids: [i.id], status: "open" });
                router.refresh();
              }}>
              Bring back
            </button>
          </div>
        ))}
      </div>
    </details>
  );
}
