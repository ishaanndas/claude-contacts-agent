"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { EventNote, NoteGroup, NoteVia } from "@/lib/event-notes";

// Kept here: lib/event-notes pulls in server-only modules, so a client component imports types only.
const VIA_LABEL: Record<NoteVia, string> = {
  instantly: "Instantly reply in their thread",
  "gmail-re": "From ishaan@techbrig.co, in their thread with Sam",
  "gmail-new": "New email from ishaan@techbrig.co",
};
import { lint } from "@/lib/ready-lint";
import { btn, btnPrimary, GroupLabel } from "./Page";
import { useOpenPerson } from "./PersonPanel";

// Ready to send > Event: one personal note per guest, grouped (signed up / said yes / already talked).
// Edits save on blur. Nothing goes out until a Send button is pressed and confirmed.
const tap = `${btn} min-h-11 px-4 text-[13px] sm:min-h-0 sm:px-3 sm:text-xs`;
const tapPrimary = `${btnPrimary} min-h-12 px-5 text-sm sm:min-h-0 sm:px-3 sm:text-xs`;
const SECTIONS: { grp: NoteGroup; label: string; aside: string }[] = [
  { grp: "guest", label: "Signed up", aside: "approved on Luma" },
  { grp: "interested", label: "Said yes, not on the list yet", aside: "each note carries the Luma link" },
  { grp: "talked", label: "Already talked", aside: "had or booked a call; shorter notes" },
];
type Result = { id: number; name: string; status: string; detail: string };

async function post(body: unknown) {
  const r = await fetch("/api/ready", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}

export function EventNotes({ event, notes }: { event: string; notes: EventNote[] }) {
  const router = useRouter();
  const [texts, setTexts] = useState<Record<number, string>>(() => Object.fromEntries(notes.map((n) => [n.id, n.draft])));
  const [subjects, setSubjects] = useState<Record<number, string>>(() => Object.fromEntries(notes.map((n) => [n.id, n.subject])));
  const [checked, setChecked] = useState<Record<number, boolean>>(() => Object.fromEntries(notes.map((n) => [n.id, n.checked])));
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Result[] | null>(null);
  const [gone, setGone] = useState<Set<number>>(new Set());

  // Lint runs on the text as edited; the server's other flags (no email, status) stay as they were.
  const flagsOf = (n: EventNote) => {
    if (n.state === "sent") return [];
    const saved = lint(n.draft, "Ishaan");
    return [...lint(texts[n.id] ?? "", "Ishaan"), ...n.flags.filter((f) => !saved.includes(f)), ...(n.via !== "gmail-new" || (subjects[n.id] ?? "").trim() ? [] : ["No subject"])];
  };
  const drafts = notes.filter((n) => n.state === "draft" && !gone.has(n.id));
  const picked = drafts.filter((n) => checked[n.id] && !flagsOf(n).length);
  const sent = notes.filter((n) => n.state === "sent");

  const saveText = (n: EventNote) => texts[n.id] !== n.draft && post({ action: "note_save", event, id: n.id, text: texts[n.id] });
  const saveSubject = (n: EventNote) => subjects[n.id] !== n.subject && post({ action: "note_save", event, id: n.id, subject: subjects[n.id] });
  const toggle = (n: EventNote, on: boolean) => {
    setChecked((c) => ({ ...c, [n.id]: on }));
    post({ action: "note_save", event, id: n.id, on });
  };
  const send = async (ids: number[]) => {
    setBusy(true);
    const r = await post({ action: "note_send", event, ids, texts: Object.fromEntries(ids.map((id) => [id, texts[id]])), subjects: Object.fromEntries(ids.map((id) => [id, subjects[id]])) });
    setBusy(false);
    setConfirm(false);
    setResults(r.results ?? [{ id: 0, name: "", status: "failed", detail: r.error || "Send failed" }]);
    router.refresh();
  };

  return (
    <div className="pb-28">
      <div className="mt-4 rounded-xl border border-border bg-surface px-4 py-3 text-[13px] text-muted">
        {drafts.length} drafts · {sent.length} sent · {drafts.filter((n) => n.via === "instantly").length} in their Instantly thread (you on CC), {drafts.filter((n) => n.via === "gmail-re").length} from ishaan@techbrig.co in their thread with Sam, {drafts.filter((n) => n.via === "gmail-new").length} as new emails from ishaan@techbrig.co. Nothing is sent until you press Send and confirm.
      </div>
      {results && (
        <div className="mt-3 rounded-xl border border-border bg-surface px-4 py-3 text-[13px]">
          {results.map((r) => (
            <div key={r.id} className={r.status === "sent" ? "text-ink" : "text-destructive"}>
              {r.name}: {r.status} {r.detail ? `· ${r.detail}` : ""}
            </div>
          ))}
        </div>
      )}
      {SECTIONS.map((s) => {
        const rows = drafts.filter((n) => n.grp === s.grp);
        if (!rows.length) return null;
        const allOn = rows.every((n) => checked[n.id]);
        return (
          <section key={s.grp} className="mt-8">
            <GroupLabel aside={<span className="hidden sm:inline">{s.aside}</span>}>
              {s.label} <span className="tabular-nums text-dim">{rows.length}</span>
              <button type="button" className="ml-3 text-[11px] font-semibold text-primary" onClick={() => rows.forEach((n) => toggle(n, !allOn))}>
                {allOn ? "Untick all" : "Tick all"}
              </button>
            </GroupLabel>
            <div className="space-y-3">
              {rows.map((n) => (
                <NoteCard
                  key={n.id}
                  n={n}
                  text={texts[n.id] ?? ""}
                  subject={subjects[n.id] ?? ""}
                  flags={flagsOf(n)}
                  checked={!!checked[n.id]}
                  onText={(t) => setTexts((x) => ({ ...x, [n.id]: t }))}
                  onSubject={(t) => setSubjects((x) => ({ ...x, [n.id]: t }))}
                  onBlurText={() => saveText(n)}
                  onBlurSubject={() => saveSubject(n)}
                  onCheck={(on) => toggle(n, on)}
                  onRemove={async () => {
                    await post({ action: "note_remove", event, id: n.id });
                    setGone((g) => new Set(g).add(n.id));
                  }}
                  onSend={() => send([n.id])}
                />
              ))}
            </div>
          </section>
        );
      })}
      {sent.length > 0 && (
        <details className="mt-10 rounded-xl border border-border bg-surface px-4 py-2 text-[13px] text-muted">
          <summary className="cursor-pointer font-semibold text-ink">Sent ({sent.length})</summary>
          <ul className="mt-2 space-y-0.5">
            {sent.map((n) => (
              <li key={n.id}>
                {n.name} <span className="text-dim">· {n.sent_detail}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-surface/95 px-4 py-3 backdrop-blur sm:static sm:mt-6 sm:border-0 sm:bg-transparent sm:px-0">
        {confirm ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-semibold text-ink">Send {picked.length} note{picked.length === 1 ? "" : "s"} now?</span>
            <button type="button" className={tapPrimary} disabled={busy} onClick={() => send(picked.map((n) => n.id))}>
              {busy ? "Sending…" : "Yes, send"}
            </button>
            <button type="button" className={tap} onClick={() => setConfirm(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className={tapPrimary} disabled={!picked.length} onClick={() => setConfirm(true)}>
            Send selected ({picked.length})
          </button>
        )}
      </div>
    </div>
  );
}

function NoteCard({
  n, text, subject, flags, checked, onText, onSubject, onBlurText, onBlurSubject, onCheck, onRemove, onSend,
}: {
  n: EventNote; text: string; subject: string; flags: string[]; checked: boolean;
  onText: (t: string) => void; onSubject: (t: string) => void; onBlurText: () => void; onBlurSubject: () => void; onCheck: (on: boolean) => void; onRemove: () => void; onSend: () => Promise<void>;
}) {
  const openPerson = useOpenPerson();
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  const tickable = !flags.length;
  return (
    <article className={`rounded-xl border bg-surface ${checked && tickable ? "border-primary" : "border-border"}`}>
      <header className="flex items-start gap-1 px-2 pt-2 sm:gap-2 sm:px-3">
        <label className="flex cursor-pointer p-2.5" title={tickable ? "Include in Send selected" : "Fix the draft first"}>
          <input type="checkbox" className="size-5 accent-[var(--primary-btn)] sm:size-4" checked={checked && tickable} disabled={!tickable} onChange={(e) => onCheck(e.target.checked)} aria-label={`Send to ${n.name}`} />
        </label>
        <div className="min-w-0 flex-1 pt-1.5">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <button type="button" className="text-left text-[15px] font-semibold text-ink hover:underline" onClick={() => openPerson(n.id)}>
              {n.name}
            </button>
            {[n.title, n.company].filter(Boolean).length > 0 && <span className="text-xs text-muted">{[n.title, n.company].filter(Boolean).join(", ")}</span>}
            {n.angle && <span className="rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-semibold text-primary">{n.angle}</span>}
          </div>
          <div className="mt-0.5 break-words text-[11px] text-dim">
            {VIA_LABEL[n.via]}
            {n.via === "instantly" ? ` · from ${n.from}` : ""} · to {n.to}
            {n.cc.length ? ` · cc ${n.cc.join(", ")}` : ""}
            {n.meet && text.includes(n.meet.split(/[,(]/)[0].trim()) ? ` · names ${n.meet}` : ""}
            {n.other_draft ? " · also has a follow-up draft in the main queue" : ""}
          </div>
        </div>
      </header>
      <div className="px-4 pb-3 pt-2">
        {n.via !== "gmail-new" ? (
          <div className="mb-2 truncate text-[12px] text-dim">Subject: {n.send_subject}</div>
        ) : (
        <input
          value={subject}
          onChange={(e) => onSubject(e.target.value)}
          onBlur={onBlurSubject}
          placeholder="Subject"
          className="mb-2 w-full rounded-lg border border-border bg-canvas px-3 py-1.5 text-[13px] text-ink focus:border-primary focus:outline-none"
        />
        )}
        <textarea
          value={text}
          onChange={(e) => onText(e.target.value)}
          onBlur={onBlurText}
          rows={Math.min(16, Math.max(5, text.split("\n").length + 1))}
          className="w-full rounded-lg border border-border bg-canvas px-3 py-2 text-[15px] leading-relaxed text-ink focus:border-primary focus:outline-none sm:text-[13px]"
        />
        {flags.length > 0 && <p className="mt-1 text-[12px] font-medium text-destructive">{flags.join(" · ")}</p>}
        {n.context && (
          <details className="mt-1 text-[11px] text-dim">
            <summary className="cursor-pointer py-1">What this was written from</summary>
            <p className="whitespace-pre-wrap break-words">{n.context}</p>
          </details>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {n.draft_by && <span className="text-[11px] text-dim">Drafted by {n.draft_by}</span>}
          <span className="ml-auto" />
          <button type="button" className={tap} onClick={onRemove} title="Drop this note">
            Remove
          </button>
          {asking ? (
            <>
              <span className="text-[12px] font-semibold text-ink">Send to {n.to} now?</span>
              <button
                type="button"
                className={tapPrimary}
                disabled={sending}
                onClick={async () => {
                  setSending(true);
                  await onSend();
                  setSending(false);
                  setAsking(false);
                }}
              >
                {sending ? "Sending…" : "Yes, send"}
              </button>
              <button type="button" className={tap} onClick={() => setAsking(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className={tap} disabled={!tickable} onClick={() => setAsking(true)}>
              Send
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
