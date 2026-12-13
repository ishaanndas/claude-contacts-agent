"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { Held, ReadyItem, SendResult } from "@/lib/ready";
import { lint } from "@/lib/ready-lint";
import { day as fmtDay } from "@/lib/format";
import { btn, btnPrimary, GroupLabel } from "./Page";
import { setPanelOrder, useOpenPerson } from "./PersonPanel";

const LANE_TONE: Record<string, string> = {
  waiting: "bg-warning-soft text-warning",
  hot: "bg-destructive-soft text-destructive",
  event: "bg-primary-soft text-primary",
  later: "bg-surface-hover text-muted",
};
const VIA: Record<string, string> = { instantly: "Instantly reply", gmail: "Gmail thread", linkedin: "LinkedIn", none: "No thread to reply in" };
// Bigger buttons on phones (44px tap height), normal size from sm up.
const tap = `${btn} min-h-11 px-4 text-[13px] sm:min-h-0 sm:px-3 sm:text-xs`;
const tapPrimary = `${btnPrimary} min-h-12 px-5 text-sm sm:min-h-0 sm:px-3 sm:text-xs`;
const short = (u: string | null) => (u ? u.replace(/^https?:\/\/(www\.)?/, "") : "");

async function post(body: unknown) {
  const r = await fetch("/api/ready", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}

type Group = { lane: string; label: string; aside: string };
export type SortId = "lane" | "campaign" | "newest" | "oldest" | "restaurants";
type Section = { key: string; label: string; aside: string; rows: ReadyItem[] };

const lastIn = (i: ReadyItem) => i.last_in_at ?? "";
const newest = (a: ReadyItem, b: ReadyItem) => lastIn(b).localeCompare(lastIn(a));

// How the cards are cut into sections. Needs you always stays on top, outside these.
function sectionsFor(rows: ReadyItem[], groups: Group[], sort: SortId): Section[] {
  const byLane = (list: ReadyItem[], prefix = "") =>
    groups.map((g) => ({ key: prefix + g.lane, label: `${prefix ? `${prefix} · ` : ""}${g.label}`, aside: g.aside, rows: list.filter((i) => i.lane === g.lane) }));
  if (sort === "newest" || sort === "oldest") {
    const list = [...rows].sort(sort === "newest" ? newest : (a, b) => -newest(a, b));
    return [{ key: sort, label: sort === "newest" ? "Latest reply first" : "Oldest reply first", aside: "by when they last wrote", rows: list }];
  }
  if (sort === "campaign") {
    const m = new Map<string, ReadyItem[]>();
    for (const i of rows) m.set(i.campaign ?? "No campaign", [...(m.get(i.campaign ?? "No campaign") ?? []), i]);
    return [...m]
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
      .map(([name, list]) => ({ key: name, label: name, aside: "latest reply first", rows: [...list].sort(newest) }));
  }
  if (sort === "restaurants") {
    const r = rows.filter((i) => i.restaurant).sort(newest);
    return [{ key: "restaurants", label: "Restaurants", aside: "CC you and my restaurant partner", rows: r }, ...byLane(rows.filter((i) => !i.restaurant))];
  }
  return byLane(rows);
}

export function ReadyQueue({ items, groups, view, sort = "lane" }: { items: ReadyItem[]; groups: Group[]; view: "list" | "cards" | "grouped"; sort?: SortId }) {
  const router = useRouter();
  const [texts, setTexts] = useState<Record<number, string>>(() => Object.fromEntries(items.map((i) => [i.id, i.draft])));
  const [checked, setChecked] = useState<Record<number, boolean>>(() => Object.fromEntries(items.map((i) => [i.id, i.checked])));
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<SendResult[] | null>(null);
  const [gone, setGone] = useState<Set<number>>(new Set());

  // Server data wins whenever it changes (a send, a save from chat, a refresh).
  useEffect(() => {
    setTexts(Object.fromEntries(items.map((i) => [i.id, i.draft])));
    setChecked(Object.fromEntries(items.map((i) => [i.id, i.checked])));
    setGone(new Set());
  }, [items]);
  useEffect(() => setPanelOrder(items.map((i) => i.id)), [items]);

  const live = items.filter((i) => !gone.has(i.id));
  const textOf = (i: ReadyItem) => texts[i.id] ?? i.draft;
  const flagsOf = (i: ReadyItem) => {
    const t = textOf(i);
    if (!t.trim()) return [];
    const extra = i.flags.filter((f) => /Reply would go to/.test(f));
    return [...lint(t, i.signer, i.thread.filter((m) => m.who === "them").map((m) => m.text)), ...extra];
  };
  const canTick = (i: ReadyItem) => i.can_send && !!textOf(i).trim() && !flagsOf(i).length;
  const selected = live.filter((i) => checked[i.id] && canTick(i));

  const toggle = (i: ReadyItem, on: boolean) => {
    setChecked((c) => ({ ...c, [i.id]: on }));
    post({ action: "check", id: i.id, on });
  };
  const hide = async (i: ReadyItem, body: Record<string, unknown>) => {
    setGone((g) => new Set(g).add(i.id));
    await post({ ...body, id: i.id });
    router.refresh();
  };
  const clearNote = async (i: ReadyItem) => {
    await post({ action: "note", id: i.id, note: "" });
    router.refresh();
  };
  const save = (i: ReadyItem) => {
    const t = texts[i.id] ?? "";
    if (t === i.draft) return;
    post({ action: "save", id: i.id, text: t });
  };
  const send = async () => {
    setBusy(true);
    try {
      const r = await post({ action: "send", ids: selected.map((i) => i.id), texts: Object.fromEntries(selected.map((i) => [i.id, texts[i.id]])) });
      setResults(r.results ?? [{ id: 0, name: "", status: "failed", detail: r.error || "Send failed" }]);
    } finally {
      setBusy(false);
      setConfirm(false);
      router.refresh();
    }
  };
  // One card's own Send: just this person, with what's in their box right now.
  const sendOne = async (i: ReadyItem) => {
    const r = await post({ action: "send", ids: [i.id], texts: { [i.id]: textOf(i) } });
    setResults(r.results ?? [{ id: i.id, name: i.name, status: "failed", detail: r.error || "Send failed" }]);
    router.refresh();
  };
  const boxes = new Set(selected.map((i) => i.mailbox)).size;

  const card = (i: ReadyItem) => (
    <Card
      key={i.id}
      i={i}
      text={textOf(i)}
      flags={flagsOf(i)}
      checked={!!checked[i.id]}
      tickable={canTick(i)}
      onText={(t) => setTexts((x) => ({ ...x, [i.id]: t }))}
      onBlur={() => save(i)}
      onCheck={(on) => toggle(i, on)}
      onSkip={() => hide(i, { action: "skip" })}
      onSnooze={() => hide(i, { action: "snooze", days: 7 })}
      onClearNote={() => clearNote(i)}
      onSend={() => sendOne(i)}
    />
  );

  const needs = live.filter((i) => i.needs_you);
  const rest = live.filter((i) => !i.needs_you);

  return (
    <div className="mt-4">
      {/* Phones: a bar fixed to the bottom of the screen. Desktop: sticky at the top. */}
      <div className="fixed inset-x-0 bottom-0 z-20 flex flex-wrap items-center gap-3 border-t border-border bg-canvas/95 px-4 py-3 backdrop-blur md:sticky md:top-0 md:bottom-auto md:-mx-6 md:border-t-0 md:border-b md:px-6 md:py-2.5">
        <span className="text-sm text-muted">
          <span className="font-semibold tabular-nums text-ink">{selected.length}</span> ticked
          {selected.length > 0 && <span className="hidden text-dim sm:inline"> · from {boxes} mailbox{boxes === 1 ? "" : "es"}</span>}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {confirm ? (
            <>
              <span className="text-xs text-ink">Send {selected.length} now?</span>
              <button type="button" className={tapPrimary} disabled={busy} onClick={send}>
                {busy ? "Sending…" : "Yes, send"}
              </button>
              <button type="button" className={tap} disabled={busy} onClick={() => setConfirm(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className={tapPrimary} disabled={!selected.length} onClick={() => setConfirm(true)}>
              Send selected
            </button>
          )}
        </div>
      </div>

      {results && (
        <div className="mt-4 rounded-xl border border-border bg-surface p-3 text-[13px]">
          <div className="mb-1 flex items-center">
            <span className="font-semibold text-ink">
              {results.filter((r) => r.status === "sent").length} sent, {results.filter((r) => r.status !== "sent").length} not sent
            </span>
            <button type="button" className="ml-auto px-2 py-1 text-xs text-dim hover:text-ink" onClick={() => setResults(null)}>
              Dismiss
            </button>
          </div>
          <ul className="space-y-0.5">
            {results.map((r) => (
              <li key={r.id} className={r.status === "sent" && !r.detail.startsWith("CHECK") ? "text-muted" : "text-destructive"}>
                {r.name}: {r.status}. {r.detail}
              </li>
            ))}
          </ul>
        </div>
      )}

      {needs.length > 0 && (
        <section className="mt-8">
          <GroupLabel aside="a question only you can answer">
            Needs you <span className="tabular-nums text-dim">{needs.length}</span>
          </GroupLabel>
          {view === "list" ? <Compact rows={needs} card={card} checked={checked} canTick={canTick} toggle={toggle} textOf={textOf} /> : <div className="space-y-3">{needs.map(card)}</div>}
        </section>
      )}

      {sectionsFor(rest, groups, sort).map((g) => {
        const rows = g.rows;
        if (!rows.length) return null;
        return (
          <section key={g.key} className="mt-8">
            <GroupLabel aside={<span className="hidden sm:inline">{g.aside}</span>}>
              {g.label} <span className="tabular-nums text-dim">{rows.length}</span>
            </GroupLabel>
            {view === "list" ? (
              <Compact rows={rows} card={card} checked={checked} canTick={canTick} toggle={toggle} textOf={textOf} />
            ) : view === "grouped" ? (
              <Grouped rows={rows} card={card} checked={checked} canTick={canTick} toggle={toggle} />
            ) : (
              <div className="space-y-3">{rows.map(card)}</div>
            )}
          </section>
        );
      })}
    </div>
  );
}

// One line per person: who, where, which lane and step, when they last wrote, the draft's first line.
// Edit opens the full card in place.
function Compact({ rows, card, checked, canTick, toggle, textOf }: { rows: ReadyItem[]; card: (i: ReadyItem) => React.ReactNode; checked: Record<number, boolean>; canTick: (i: ReadyItem) => boolean; toggle: (i: ReadyItem, on: boolean) => void; textOf: (i: ReadyItem) => string }) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const ago = (d: number | null) => (d == null ? "" : d === 0 ? "today" : `${d}d ago`);
  return (
    <ul className="overflow-hidden rounded-xl border border-border bg-surface">
      {rows.map((i) =>
        open.has(i.id) ? (
          <li key={i.id} className="border-b border-border-soft p-2 last:border-0">
            <button type="button" className="mb-1 px-2 py-1 text-[11px] font-semibold text-primary" onClick={() => setOpen((s) => new Set([...s].filter((x) => x !== i.id)))}>
              Close
            </button>
            {card(i)}
          </li>
        ) : (
          <li key={i.id} className="flex items-center gap-2 border-b border-border-soft px-2 py-1.5 last:border-0 sm:px-3">
            <label className="flex cursor-pointer items-center p-2.5">
              <input type="checkbox" className="size-5 accent-[var(--primary-btn)] sm:size-4" disabled={!canTick(i)} checked={!!checked[i.id] && canTick(i)} onChange={(e) => toggle(i, e.target.checked)} aria-label={`Send to ${i.name}`} />
            </label>
            <div className="min-w-0 flex-1 text-[13px]">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold text-ink">{i.name}</span>
                {i.company && <span className="text-muted">{i.company}</span>}
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${LANE_TONE[i.lane]}`}>{i.lane_label}</span>
                {i.step && <span className="text-[11px] text-dim">follow-up {i.step}</span>}
                <span className="text-[11px] text-dim">they wrote {ago(i.days_since_in)}</span>
                {!i.can_send && <span className="text-[11px] font-semibold text-warning">{i.via === "gmail" ? "Gmail: copy" : i.via === "linkedin" ? "LinkedIn: copy" : "can't send here"}</span>}
              </div>
              {i.note && <div className="truncate text-[12px] text-warning">{i.note}</div>}
              <div className="truncate text-[12px] text-dim">{textOf(i).replace(/^Hi [^,\n]+,?\s*/, "").split("\n").find((l) => l.trim()) || "No draft yet"}</div>
            </div>
            <button type="button" className={`${btn} min-h-10 sm:min-h-0`} onClick={() => setOpen((s) => new Set(s).add(i.id))}>
              Edit
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

// Same wording, one heading: the template once, then a row per person.
function Grouped({ rows, card, checked, canTick, toggle }: { rows: ReadyItem[]; card: (i: ReadyItem) => React.ReactNode; checked: Record<number, boolean>; canTick: (i: ReadyItem) => boolean; toggle: (i: ReadyItem, on: boolean) => void }) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const keyed = new Map<string, ReadyItem[]>();
  const single: ReadyItem[] = [];
  for (const i of rows) {
    if (i.template_key) keyed.set(i.template_key, [...(keyed.get(i.template_key) ?? []), i]);
    else single.push(i);
  }
  return (
    <div className="space-y-3">
      {[...keyed].map(([key, list]) => {
        const all = list.filter(canTick);
        const allOn = all.length > 0 && all.every((i) => checked[i.id]);
        return (
          <div key={key} className="overflow-hidden rounded-xl border border-border bg-surface">
            <div className="border-b border-border-soft px-4 py-3">
              <div className="mb-1 flex items-center gap-2 text-[11px] text-dim">
                <span>
                  Follow-up {list[0].step} · signed {list[0].signer} · {list.length} {list.length === 1 ? "person" : "people"}
                </span>
                {all.length > 0 && (
                  <label className="ml-auto flex cursor-pointer items-center gap-2 p-1.5 font-semibold text-muted">
                    <input type="checkbox" className="size-5 accent-[var(--primary-btn)] sm:size-4" checked={allOn} onChange={(e) => all.forEach((i) => toggle(i, e.target.checked))} />
                    Tick all
                  </label>
                )}
              </div>
              <p className="whitespace-pre-wrap rounded-lg bg-canvas px-3 py-2 text-[13px] leading-relaxed text-ink">{list[0].template_preview}</p>
            </div>
            <ul>
              {list.map((i) =>
                open.has(i.id) ? (
                  <li key={i.id} className="border-b border-border-soft p-2 last:border-0">
                    <button type="button" className="mb-1 px-2 py-1 text-[11px] font-semibold text-primary" onClick={() => setOpen((s) => new Set([...s].filter((x) => x !== i.id)))}>
                      Close
                    </button>
                    {card(i)}
                  </li>
                ) : (
                  <li key={i.id} className="flex items-center gap-2 border-b border-border-soft px-2 py-1.5 last:border-0 sm:px-3">
                    <label className="flex cursor-pointer items-center p-2.5">
                      <input type="checkbox" className="size-5 accent-[var(--primary-btn)] sm:size-4" disabled={!canTick(i)} checked={!!checked[i.id] && canTick(i)} onChange={(e) => toggle(i, e.target.checked)} aria-label={`Send to ${i.name}`} />
                    </label>
                    <div className="min-w-0 flex-1 text-[13px]">
                      <div className="truncate">
                        <span className="font-semibold text-ink">{i.name}</span>
                        {i.company && <span className="text-muted"> · {i.company}</span>}
                        {i.flags.length > 0 && <span className="text-destructive"> · {i.flags[0]}</span>}
                      </div>
                      <div className="truncate text-[11px] text-dim">
                        {i.demo && (
                          <a href={i.demo} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                            {short(i.demo)}
                          </a>
                        )}
                        {i.demo && i.calendar ? " · " : ""}
                        {i.calendar && short(i.calendar)}
                        {i.cc.length ? ` · cc ${i.cc.join(", ")}` : ""}
                        {i.mailbox ? ` · ${i.mailbox}` : ""}
                      </div>
                    </div>
                    <button type="button" className={`${btn} min-h-10 sm:min-h-0`} onClick={() => setOpen((s) => new Set(s).add(i.id))}>
                      Edit
                    </button>
                  </li>
                ),
              )}
            </ul>
          </div>
        );
      })}
      {single.map(card)}
    </div>
  );
}

function Card({
  i, text, flags, checked, tickable, onText, onBlur, onCheck, onSkip, onSnooze, onClearNote, onSend,
}: {
  i: ReadyItem; text: string; flags: string[]; checked: boolean; tickable: boolean;
  onText: (t: string) => void; onBlur: () => void; onCheck: (on: boolean) => void; onSkip: () => void; onSnooze: () => void; onClearNote: () => void; onSend: () => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  const openPerson = useOpenPerson();
  const [all, setAll] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const shown = all ? i.thread : i.thread.slice(-1);
  const clamp = all ? "" : "line-clamp-[12]";
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setNote("Copied");
    setTimeout(() => setNote(null), 2000);
  };
  const gmailDraft = async () => {
    setNote("Saving…");
    const r = await fetch(`/api/people/${i.id}/reply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ channel: "gmail", text, subject: i.subject }) }).then((r) => r.json());
    setNote(r.ok ? r.message : r.error || "Could not save");
  };
  const when = i.lane === "waiting" ? `They wrote ${i.days_since_in === 0 ? "today" : `${i.days_since_in}d ago`}` : `You wrote ${i.days_since_out === 0 ? "today" : `${i.days_since_out}d ago`}`;
  return (
    <article className={`rounded-xl border bg-surface ${i.needs_you ? "border-warning" : checked && tickable ? "border-primary" : "border-border"}`}>
      {i.needs_you && i.note && (
        <div className="flex items-start gap-3 rounded-t-xl bg-warning-soft px-4 py-3">
          <p className="flex-1 text-[15px] font-semibold leading-snug text-ink">{i.note}</p>
          <button type="button" className={tap} onClick={onClearNote} title="Clear the question once it's handled">
            Done
          </button>
        </div>
      )}
      <header className="flex items-start gap-1 px-2 pt-2 sm:gap-2 sm:px-3">
        {/* No tick until there is a sendable draft. */}
        {i.can_send && (!i.needs_you || text.trim()) ? (
          <label className="flex cursor-pointer p-2.5" title={tickable ? "Include in Send selected" : "Write or fix the draft first"}>
            <input type="checkbox" className="size-5 accent-[var(--primary-btn)] sm:size-4" checked={checked && tickable} disabled={!tickable} onChange={(e) => onCheck(e.target.checked)} aria-label={`Send to ${i.name}`} />
          </label>
        ) : (
          <span className="w-2" />
        )}
        <div className="min-w-0 flex-1 pt-1.5">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <button type="button" className="text-left text-[15px] font-semibold text-ink hover:underline" onClick={() => openPerson(i.id)}>
              {i.name}
            </button>
            {i.company && <span className="text-xs text-muted">{i.company}</span>}
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${LANE_TONE[i.lane]}`}>{i.lane_label}</span>
            {i.step && <span className="text-[11px] text-dim">Follow-up {i.step} of {i.max_steps}</span>}
          </div>
          <div className="mt-0.5 break-words text-[11px] text-dim">
            {VIA[i.via]}
            {i.mailbox ? ` · from ${i.mailbox}` : ""}
            {i.to ? ` · to ${i.to}` : ""}
            {i.cc.length ? ` · cc ${i.cc.join(", ")}` : ""}
            {i.campaign ? ` · ${i.campaign}` : ""}
            {i.restaurant ? " · restaurant" : ""}
          </div>
          {i.subject && <div className="mt-0.5 truncate text-[11px] text-dim">Subject: {i.subject}</div>}
        </div>
        <div className="shrink-0 pr-2 pt-2 text-right text-xs font-semibold text-ink">{when}</div>
      </header>

      {i.note && !i.needs_you && (
        <div className="mx-4 mt-2 flex items-start gap-2 rounded-lg bg-primary-soft px-3 py-2 text-[13px] text-ink">
          <span className="flex-1">{i.note}</span>
          <button type="button" className="text-[11px] font-semibold text-muted hover:text-ink" onClick={onClearNote}>
            Clear
          </button>
        </div>
      )}

      <div className="px-4 pt-2">
        {i.thread.length > 1 && (
          <button type="button" className="mb-1 py-1 text-[12px] font-semibold text-primary" onClick={() => setAll(!all)}>
            {all ? "Show only the last message" : `Show the last ${i.thread.length} messages`}
          </button>
        )}
        <div className="space-y-2">
          {shown.map((m, k) => (
            <div key={k} className={`rounded-lg px-3 py-2 text-[13px] ${m.who === "them" ? "bg-warning-soft" : "bg-surface-hover"}`}>
              <div className="mb-0.5 text-[11px] font-semibold text-muted">
                {m.name} said · {fmtDay(m.at)}
              </div>
              <p className={`whitespace-pre-wrap break-words text-ink ${clamp}`}>{m.text || "(no text)"}</p>
            </div>
          ))}
        </div>
      </div>

      <div className="px-4 pb-3 pt-2">
        <textarea
          value={text}
          onChange={(e) => onText(e.target.value)}
          onBlur={onBlur}
          rows={Math.min(14, Math.max(4, text.split("\n").length + 1))}
          placeholder={i.lane === "waiting" ? "They wrote last. Write the reply here, or ask Claude to draft it (save_draft)." : "Draft"}
          className="w-full rounded-lg border border-border bg-canvas px-3 py-2 text-[15px] leading-relaxed text-ink placeholder:text-dim focus:border-primary focus:outline-none sm:text-[13px]"
        />
        {flags.length > 0 && <p className="mt-1 text-[12px] font-medium text-destructive">{flags.join(" · ")}</p>}
        {i.notes.length > 0 && <p className="mt-1 text-[11px] text-dim">{i.notes.join(" · ")}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {i.draft_source === "saved" && <span className="text-[11px] text-dim">Saved draft{i.draft_by ? ` by ${i.draft_by}` : ""}</span>}
          {i.draft_source === "template" && <span className="text-[11px] text-dim">Template, step {i.step}</span>}
          <span className="ml-auto" />
          {note && <span className="text-[11px] text-muted">{note}</span>}
          {(i.via === "gmail" || i.via === "linkedin" || i.via === "none") && (
            <button type="button" className={tap} disabled={!text.trim()} onClick={copy}>
              Copy
            </button>
          )}
          {i.via === "gmail" && (
            <>
              {i.gmail_link && (
                <a className={tap} href={i.gmail_link} target="_blank" rel="noreferrer">
                  Open in Gmail
                </a>
              )}
              <button type="button" className={tap} disabled={!text.trim() || flags.length > 0} onClick={gmailDraft}>
                Save as Gmail draft
              </button>
            </>
          )}
          {i.via === "linkedin" && i.linkedin && (
            <a className={tap} href={i.linkedin} target="_blank" rel="noreferrer">
              Open LinkedIn
            </a>
          )}
          <button type="button" className={tap} onClick={onSkip} title="Hide until tomorrow">
            Skip
          </button>
          <button type="button" className={tap} onClick={onSnooze} title="Hide for 7 days, or until they write">
            Snooze 7 days
          </button>
          {i.can_send &&
            (asking ? (
              <>
                <span className="text-xs text-ink">Send to {i.to ?? i.name} now?</span>
                <button
                  type="button"
                  className={tapPrimary}
                  disabled={sending}
                  onClick={async () => {
                    setSending(true);
                    await onSend().finally(() => (setSending(false), setAsking(false)));
                  }}
                >
                  {sending ? "Sending…" : "Yes, send"}
                </button>
                <button type="button" className={tap} disabled={sending} onClick={() => setAsking(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button type="button" className={tapPrimary} disabled={!tickable} title={tickable ? `Send this one now from ${i.mailbox}` : "Write or fix the draft first"} onClick={() => setAsking(true)}>
                Send
              </button>
            ))}
        </div>
      </div>
    </article>
  );
}

export function HeldList({ held }: { held: Held[] }) {
  const router = useRouter();
  if (!held.length) return null;
  return (
    <ul className="overflow-hidden rounded-xl border border-border bg-surface text-[13px]">
      {held.map((h) => (
        <li key={h.id} className="flex items-center gap-3 border-b border-border-soft px-4 py-2 last:border-0">
          <div className="min-w-0 flex-1">
            <span className="text-ink">{h.name}</span>
            <span className="text-xs text-dim">
              {" "}
              · {h.kind === "snooze" ? "Snoozed" : "Skipped"} until {fmtDay(h.until)}
              {h.reason ? ` · ${h.reason}` : ""}
            </span>
          </div>
          <button type="button" className={`${btn} min-h-10 sm:min-h-0`} onClick={async () => (await post({ action: "unhold", id: h.id }), router.refresh())}>
            Bring back
          </button>
        </li>
      ))}
    </ul>
  );
}
