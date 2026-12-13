"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { campaignUrl, liUrl, uniboxUrl, WHO } from "@/lib/constants";
import { newPart, readable } from "@/lib/text";
import { StatusSelect } from "./PeopleList";
import { btn, btnPrimary } from "./Page";
import { tagLabel, TAGS } from "@/lib/tags";
import { ContactLinks } from "./ContactLinks";
import { Avatar } from "./Avatar";

type Touch = { id: number; at: string; channel: string; dir: string; subject: string | null; body: string | null; data: string | null };
type Membership = { kind: string; ref_id: string; state: string | null; at: string | null; data: string | null; name: string | null; event_date?: string | null };
type Detail = {
  person: Record<string, any>;
  memberships: Membership[];
  touches: Touch[];
  ids?: { kind: string; value: string }[];
  tags?: { tag: string; source: string }[];
  route: { instantly: { mailbox: string; subject: string } | null; gmail: string[] };
};

// The list on screen registers its order so the panel can step to the next person.
let ORDER: number[] = [];
export const setPanelOrder = (ids: number[]) => void (ORDER = ids);

export function useOpenPerson() {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  return useCallback(
    (id: number | null) => {
      const n = new URLSearchParams(sp.toString());
      if (id == null) n.delete("open");
      else n.set("open", String(id));
      const q = n.toString();
      router.replace(q ? `${path}?${q}` : path, { scroll: false });
    },
    [router, path, sp],
  );
}

const patch = (body: unknown) => fetch("/api/people", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.ok);

const dayLabel = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const short = (s: string, n = 34) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

type Thread = { key: string; channel: string; subject: string; mailbox: string | null; campaign: string | null; msgs: { t: Touch; d: Record<string, any> }[]; last: string };

export function PanelHost() {
  const sp = useSearchParams();
  const id = Number(sp.get("open")) || null;
  return id ? <PersonPanel key={id} id={id} /> : null;
}

function PersonPanel({ id }: { id: number }) {
  const openPerson = useOpenPerson();
  const router = useRouter();
  const [d, setD] = useState<Detail | null>(null);
  const [note, setNote] = useState("");
  const [full, setFull] = useState<Set<number>>(new Set());
  const scroller = useRef<HTMLDivElement>(null);

  const load = useCallback(
    (pull = false) =>
      fetch(`/api/people/${id}${pull ? "?pull=1" : ""}`)
        .then((r) => r.json())
        .then((j) => {
          if (!j.person) return;
          setD(j);
          if (!pull) setNote(j.person.note ?? "");
        }),
    [id],
  );

  useEffect(() => {
    load().then(() => load(true));
  }, [load]);

  // Land on the latest message.
  useEffect(() => {
    if (d) scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [d?.touches.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const step = useCallback(
    (dir: 1 | -1) => {
      const i = ORDER.indexOf(id);
      const next = ORDER[i + dir];
      if (i >= 0 && next) openPerson(next);
    },
    [id, openPerson],
  );

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
      if (e.key === "Escape" && !typing) openPerson(null);
      if (!typing && (e.key === "j" || e.key === "ArrowDown")) (e.preventDefault(), step(1));
      if (!typing && (e.key === "k" || e.key === "ArrowUp")) (e.preventDefault(), step(-1));
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [openPerson, step]);

  // One card per conversation: an email thread (same thread id, else same subject)
  // or the LinkedIn chat. Cards are ordered by their latest message.
  const threads = useMemo<Thread[]>(() => {
    if (!d) return [];
    const map = new Map<string, Thread>();
    for (const t of d.touches) {
      const data = t.data ? JSON.parse(t.data) : {};
      const subj = (t.subject || "").replace(/^((re|fwd?|aw):\s*)+/i, "").trim();
      const key = t.channel === "linkedin" ? "linkedin" : t.channel === "meeting" ? "meeting" : data.thread ? `t:${data.thread}` : `s:${subj.toLowerCase() || t.id}`;
      const th: Thread = map.get(key) ?? { key, channel: t.channel, subject: t.channel === "linkedin" ? "LinkedIn messages" : t.channel === "meeting" ? "Calls and meetings" : subj || "(no subject)", mailbox: data.mailbox ?? null, campaign: data.campaign ?? null, msgs: [], last: t.at };
      th.msgs.push({ t, d: data });
      if (t.at > th.last) th.last = t.at;
      if (!th.mailbox && data.mailbox) th.mailbox = data.mailbox;
      map.set(key, th);
    }
    return [...map.values()].sort((x, y) => x.last.localeCompare(y.last));
  }, [d]);

  if (!d) {
    return (
      <Shell onClose={() => openPerson(null)}>
        <p className="p-8 text-sm text-muted">Loading…</p>
      </Shell>
    );
  }

  const p = d.person;
  const camps = d.memberships.filter((m) => m.kind === "campaign");
  const events = d.memberships.filter((m) => m.kind === "event");
  const extra = p.extra ? JSON.parse(p.extra) : null;
  const campName = (cid: string | null) => (cid ? camps.find((c) => c.ref_id === cid)?.name ?? null : null);
  const theirName = p.first_name || p.full_name.split(" ")[0];
  const nextCall = d.touches.find((t) => t.channel === "meeting" && new Date(t.at) > new Date());

  return (
    <Shell onClose={() => openPerson(null)}>
      {/* Header */}
      <div className="shrink-0 border-b border-border px-5 pb-2.5 pt-3">
        <div className="flex items-start gap-3">
          <Avatar name={p.full_name} url={p.photo_url} size={56} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-serif text-[22px] leading-tight text-ink">
              {p.starred ? <span className="mr-1 text-warning">★</span> : null}
              {p.full_name}
            </h2>
            <p className="truncate text-sm text-muted">{[p.title, p.company, p.location].filter(Boolean).join(" · ")}</p>
            <div className="mt-1">
              <ContactLinks name={p.full_name} company={p.company} email={p.email} linkedin={p.linkedin} website={p.website} full />
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button type="button" aria-label="Previous person" onClick={() => step(-1)} className="rounded p-1.5 text-muted hover:bg-surface-hover hover:text-ink">
              ↑
            </button>
            <button type="button" aria-label="Next person" onClick={() => step(1)} className="rounded p-1.5 text-muted hover:bg-surface-hover hover:text-ink">
              ↓
            </button>
            <button type="button" aria-label="Close" onClick={() => openPerson(null)} className="rounded p-1.5 text-muted hover:bg-surface-hover hover:text-ink">
              ✕
            </button>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="rounded-md border border-border px-1.5">
            <StatusSelect id={id} value={p.status} onChange={() => router.refresh()} />
          </span>
          <button type="button" className={btn} onClick={async () => (await patch({ ids: [id], starred: !p.starred }), setD({ ...d, person: { ...p, starred: p.starred ? 0 : 1 } }), router.refresh())}>
            {p.starred ? "★ Starred" : "☆ Star"}
          </button>
          {p.email && camps.length > 0 && (
            <a className={btn} href={uniboxUrl(p.email)} target="_blank" rel="noreferrer">
              Instantly ↗
            </a>
          )}
          <FindSimilar id={id} />
          {nextCall && (
            <span className="rounded-md bg-success-soft px-2 py-1 text-xs font-semibold text-success" title={nextCall.subject ?? ""}>
              Call {dayLabel(nextCall.at)}, {time(nextCall.at)}
            </span>
          )}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          {(d.ids ?? []).filter((i) => i.kind === "email" && i.value !== p.email).map((i) => (
            <span key={i.value} className="select-all text-muted">
              {i.value}
            </span>
          ))}
          <AddEmail id={id} onDone={() => load(true)} />
          <label className="flex items-center gap-1">
            Who
            <select aria-label="Who" defaultValue={p.who ?? ""} onChange={(e) => patch({ ids: [id], who: e.target.value || null })} className="rounded bg-transparent text-ink hover:bg-surface-hover">
              <option value="">Not set</option>
              {WHO.map((w) => (
                <option key={w}>{w}</option>
              ))}
            </select>
          </label>
          {p.client_name && <span className="font-semibold text-success">Client: {p.client_name}</span>}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
          {(d.tags ?? []).map((t) => (
            <span key={t.tag} className="flex items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 font-medium text-ink" title={t.source === "auto" ? "Tagged automatically" : "Tagged by hand"}>
              {tagLabel(t.tag)}
              <button type="button" aria-label={`Remove ${tagLabel(t.tag)}`} className="text-dim hover:text-ink" onClick={async () => (await patch({ ids: [id], tag: t.tag, on: false }), load(true), router.refresh())}>
                ×
              </button>
            </span>
          ))}
          <select
            aria-label="Add industry"
            value=""
            onChange={async (e) => e.target.value && (await patch({ ids: [id], tag: e.target.value, on: true }), load(true), router.refresh())}
            className="rounded bg-transparent text-muted hover:bg-surface-hover">
            <option value="">+ Industry</option>
            {TAGS.filter((t) => !(d.tags ?? []).some((x) => x.tag === t.id)).map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        {camps.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {camps.map((c) => {
              const data = c.data ? JSON.parse(c.data) : {};
              return (
                <a
                  key={c.ref_id}
                  href={campaignUrl(c.ref_id)}
                  target="_blank"
                  rel="noreferrer"
                  title={c.name ?? ""}
                  className="rounded-full border border-border px-2 py-0.5 text-[11px] text-ink hover:border-primary">
                  {short(c.name ?? "Campaign")} <span className="text-dim">· {c.state}{data.step ? ` · step ${data.step}` : ""}</span>
                </a>
              );
            })}
          </div>
        )}
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => note !== (p.note ?? "") && patch({ ids: [id], note })}
          placeholder="Add a note"
          className="mt-2 w-full rounded-md border border-transparent bg-canvas px-2.5 py-1 text-xs text-ink placeholder:text-dim hover:border-border focus:border-primary focus:outline-none"
        />
      </div>

      <div className="max-h-[48%] shrink-0 overflow-y-auto border-b border-border bg-canvas px-5 py-3">
        <ResearchCard id={id} name={theirName} />
        <EventsTogether events={events} />
      </div>

      {/* Email chain: one card per thread, newest thread last, right above the reply box */}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto bg-canvas px-5 py-4">
        {extra?.working_on && (
          <div className="mb-4 rounded-lg border border-border-soft bg-surface px-3 py-2 text-xs text-muted">
            <span className="font-semibold text-ink">Told us at an event: </span>
            {extra.working_on}
            {extra.looking_for ? ` · Looking for: ${extra.looking_for}` : ""}
          </div>
        )}
        {threads.length === 0 && <p className="py-10 text-center text-sm text-muted">No messages yet.</p>}
        <div className="flex flex-col gap-3">
          {threads.map((th, i) => (
            <ThreadCard key={th.key} th={th} theirName={theirName} campaign={campName(th.campaign)} open={i >= threads.length - 2} full={full} setFull={setFull} />
          ))}
        </div>
      </div>

      <Composer d={d} id={id} onSent={() => load(true)} />
    </Shell>
  );
}

function ThreadCard({
  th,
  theirName,
  campaign,
  open: startOpen,
  full,
  setFull,
}: {
  th: Thread;
  theirName: string;
  campaign: string | null;
  open: boolean;
  full: Set<number>;
  setFull: (f: (s: Set<number>) => Set<number>) => void;
}) {
  const [open, setOpen] = useState(startOpen);
  const real = th.msgs.filter((m) => !m.d.auto);
  const lastIn = [...real].reverse().find((m) => m.t.dir === "in");
  const lastMsg = th.msgs[th.msgs.length - 1];
  const waiting = lastMsg?.t.dir === "in" && !lastMsg.d.auto;
  const channel = th.channel === "linkedin" ? "LinkedIn" : th.channel === "gmail" ? "Gmail" : th.channel === "meeting" ? "Calendar" : "Email";
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-surface-hover">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-ink">{th.subject}</div>
          <div className="mt-0.5 truncate text-[11px] text-dim">
            {channel}
            {th.mailbox ? ` · ${th.mailbox}` : ""}
            {campaign ? ` · ${campaign}` : ""} · {th.msgs.length} message{th.msgs.length === 1 ? "" : "s"}
          </div>
          {!open && lastMsg && (
            <div className="mt-1 truncate text-xs text-muted">
              <span className="font-semibold">{lastMsg.t.dir === "out" ? "You said: " : `${theirName} said: `}</span>
              {newPart(lastMsg.t.body, lastMsg.t.subject).replace(/\s+/g, " ").slice(0, 140)}
            </div>
          )}
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[11px] tabular-nums text-dim">{dayLabel(th.last)}</div>
          {waiting && <div className="mt-0.5 text-[11px] font-semibold text-warning">Waiting on you</div>}
          {!waiting && lastIn && <div className="mt-0.5 text-[11px] text-dim">They replied</div>}
        </div>
      </button>
      {open && (
        <ol className="border-t border-border-soft">
          {th.msgs.map(({ t, d }) => {
            const out = t.dir === "out";
            const auto = Boolean(d.auto);
            const whole = readable(t.body, t.subject);
            const fresh = newPart(t.body, t.subject);
            const body = full.has(t.id) ? whole : fresh || whole;
            const kind = d.kind === "step" ? `campaign step${d.step ? ` ${d.step}` : ""}` : d.kind === "manual" ? "written by hand" : "";
            return (
              <li key={t.id} className={`border-b border-border-soft px-4 py-3 last:border-0 ${out ? "border-l-2 border-l-primary" : "border-l-2 border-l-warning"} ${auto ? "opacity-55" : ""}`}>
                <div className="mb-1 flex flex-wrap items-baseline gap-x-2 text-xs">
                  <span className={`font-semibold ${t.channel === "meeting" ? "text-success" : out ? "text-primary" : "text-warning"}`}>
                    {t.channel === "meeting" ? (new Date(t.at) > new Date() ? `Upcoming: ${t.subject ?? "call"}` : `Call: ${t.subject ?? "meeting"}`) : out ? "You said" : `${theirName} said`}
                  </span>
                  <span className="text-dim">
                    {dayLabel(t.at)}, {time(t.at)}
                    {kind ? ` · ${kind}` : ""}
                    {auto ? " · automatic reply" : ""}
                  </span>
                </div>
                <p className="whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-ink">{body || <span className="text-dim">(no text)</span>}</p>
                {fresh && fresh !== whole && (
                  <button
                    type="button"
                    onClick={() => setFull((s) => new Set(s.has(t.id) ? [...s].filter((x) => x !== t.id) : [...s, t.id]))}
                    className="mt-1 text-[11px] text-dim hover:text-ink">
                    {full.has(t.id) ? "Hide quoted text" : "Show quoted text"}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function Shell({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button type="button" aria-label="Close panel" onClick={onClose} className="hidden flex-1 bg-overlay sm:block" />
      <aside className="flex h-full w-full max-w-[860px] flex-col border-l border-border bg-surface shadow-2xl">{children}</aside>
    </div>
  );
}

function AddEmail({ id, onDone }: { id: number; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-primary hover:underline">
        + email
      </button>
    );
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await fetch("/api/people", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [id], add_email: v }) }).then((r) => r.json());
        if (r.ok) (setOpen(false), setV(""), setMsg(r.merged ? "Merged with an existing record" : null), onDone());
        else setMsg(r.error);
      }}>
      <input autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder="their other email" className="w-48 rounded border border-border bg-canvas px-1.5 py-0.5 text-xs text-ink" />
      <button className="text-primary">Add</button>
      {msg && <span className="text-destructive">{msg}</span>}
    </form>
  );
}

function FindSimilar({ id }: { id: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={btn}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const r = await fetch("/api/apollo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ similarTo: id }) }).then((r) => r.json());
        setBusy(false);
        if (r.searchId) router.push(`/searches/${r.searchId}`);
      }}>
      {busy ? "Searching…" : "Find similar"}
    </button>
  );
}

type Channel = "instantly" | "gmail" | "linkedin";

function Composer({ d, id, onSent }: { d: Detail; id: number; onSent: () => void }) {
  const p = d.person;
  const options: { id: Channel; label: string; ok: boolean; why?: string }[] = [
    { id: "instantly", label: "Reply in Instantly", ok: Boolean(d.route.instantly), why: "No Instantly thread yet" },
    { id: "gmail", label: "Gmail draft", ok: Boolean(p.email && d.route.gmail.length), why: !p.email ? "No email address" : "Connect Gmail on the Connections page" },
    { id: "linkedin", label: "LinkedIn", ok: Boolean(p.linkedin), why: "No LinkedIn profile" },
  ];
  const [channel, setChannel] = useState<Channel>(options.find((o) => o.ok)?.id ?? "instantly");
  const [text, setText] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [ask, setAsk] = useState("");
  const [drafting, setDrafting] = useState(false);
  // Folded to one line until used, so the conversation gets the space.
  const [expanded, setExpanded] = useState(false);
  const current = options.find((o) => o.id === channel)!;

  async function aiDraft() {
    setExpanded(true);
    setDrafting(true);
    setMsg(null);
    const r = await fetch(`/api/people/${id}/draft`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channel, instruction: ask || undefined, current: text || undefined }),
    })
      .then((r) => r.json())
      .catch(() => ({ ok: false, error: "Network error" }));
    setDrafting(false);
    if (r.ok) (setText(r.text), setConfirm(false));
    else setMsg({ ok: false, text: r.error });
  }
  const key = `draft:${id}:${channel}`;

  // Unsent text survives closing the panel.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(key) ?? "";
      setText(saved);
      if (saved) setExpanded(true);
    } catch {}
    setConfirm(false);
  }, [key]);
  useEffect(() => {
    try {
      if (text) localStorage.setItem(key, text);
      else localStorage.removeItem(key);
    } catch {}
  }, [key, text]);

  async function send() {
    if (channel === "linkedin") {
      await navigator.clipboard.writeText(text).catch(() => {});
      window.open(`${liUrl(p.linkedin)}`, "_blank");
      setMsg({ ok: true, text: "Copied. Paste it into LinkedIn." });
      return;
    }
    setBusy(true);
    const r = await fetch(`/api/people/${id}/reply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ channel, text }) })
      .then((r) => r.json())
      .catch(() => ({ ok: false, error: "Network error" }));
    setBusy(false);
    setConfirm(false);
    setMsg({ ok: r.ok, text: r.ok ? r.message : r.error });
    if (r.ok) (setText(""), setExpanded(false), onSent());
  }

  const target =
    channel === "instantly" && d.route.instantly
      ? `To ${p.email} from ${d.route.instantly.mailbox} · ${d.route.instantly.subject}`
      : channel === "gmail"
        ? `Draft to ${p.email} in ${d.route.gmail[0] ?? "Gmail"}, not sent`
        : "Copies the text and opens their LinkedIn profile";

  if (!expanded)
    return (
      <div className="shrink-0 border-t border-border bg-surface px-5 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!current.ok}
            onClick={() => setExpanded(true)}
            className="min-w-0 flex-1 truncate rounded-lg border border-border bg-canvas px-3 py-2 text-left text-sm text-dim hover:border-primary disabled:opacity-50">
            {current.ok ? `Reply to ${p.first_name || p.full_name.split(" ")[0]}…` : current.why}
          </button>
          <button type="button" onClick={aiDraft} disabled={drafting || !current.ok} className={btn}>
            {drafting ? "Drafting…" : "Draft with AI"}
          </button>
        </div>
        {msg && <p className={`mt-1 text-xs ${msg.ok ? "text-success" : "text-destructive"}`}>{msg.text}</p>}
      </div>
    );

  return (
    <div className="max-h-[55%] shrink-0 overflow-y-auto border-t border-border bg-surface px-5 pb-4 pt-3">
      <div className="flex flex-wrap items-center gap-1">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            title={o.ok ? undefined : o.why}
            disabled={!o.ok}
            onClick={() => setChannel(o.id)}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${channel === o.id ? "bg-primary-soft text-ink" : "text-muted hover:text-ink"}`}>
            {o.label}
          </button>
        ))}
      </div>
      <p className="mt-1 truncate text-[11px] text-dim">{current.ok ? target : current.why}</p>
      <div className="mt-2 flex gap-2">
        <input
          value={ask}
          onChange={(e) => setAsk(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), aiDraft())}
          placeholder="Tell AI what to say (optional), e.g. send the demo link and offer Tuesday"
          className="min-w-0 flex-1 rounded-md border border-border bg-canvas px-2.5 py-1.5 text-xs text-ink placeholder:text-dim focus:border-primary focus:outline-none"
        />
        <button type="button" onClick={aiDraft} disabled={drafting} className={btn}>
          {drafting ? "Drafting…" : text ? "Improve with AI" : "Draft with AI"}
        </button>
      </div>
      <textarea
        value={text}
        onChange={(e) => (setText(e.target.value), setConfirm(false), setMsg(null))}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && text.trim() && current.ok) (e.preventDefault(), setConfirm(true));
        }}
        rows={7}
        placeholder={current.ok ? "Write your reply" : current.why}
        disabled={!current.ok}
        className="mt-2 w-full resize-y rounded-lg border border-border bg-canvas px-3 py-2 text-sm leading-relaxed text-ink placeholder:text-dim focus:border-primary focus:outline-none disabled:opacity-50"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {!confirm ? (
          <button type="button" className={btnPrimary} disabled={!text.trim() || !current.ok || busy} onClick={() => (channel === "linkedin" ? send() : setConfirm(true))}>
            {channel === "instantly" ? "Send…" : channel === "gmail" ? "Save draft…" : "Copy and open LinkedIn"}
          </button>
        ) : (
          <span className="flex flex-wrap items-center gap-2 rounded-md bg-warning-soft px-3 py-1.5 text-xs text-ink">
            {channel === "instantly" ? `Send this to ${p.email} now?` : "Save this as a Gmail draft?"}
            <button type="button" className={btnPrimary} onClick={send} disabled={busy}>
              {busy ? "Working…" : channel === "instantly" ? "Yes, send" : "Yes, save"}
            </button>
            <button type="button" className="text-muted hover:text-ink" onClick={() => setConfirm(false)}>
              Cancel
            </button>
          </span>
        )}
        <span className="text-[11px] text-dim">⌘↵</span>
        <button type="button" onClick={() => (setExpanded(false), setConfirm(false))} className="ml-auto text-[11px] text-dim hover:text-ink">
          Fold away
        </button>
        {msg && <span className={`text-xs ${msg.ok ? "text-success" : "text-destructive"}`}>{msg.text}</span>}
      </div>
    </div>
  );
}

// ---- Research ------------------------------------------------------------------

type Research = {
  headline: string;
  summary: string;
  company: { name: string; about: string } | null;
  background: string[];
  with_ishaan: string[];
  talking_points: string[];
  links: { label: string; url: string }[];
  match: "confirmed" | "likely" | "unsure";
  match_note: string;
};
type ResearchRow = { data: Research; cost_usd: number | null; searches: number | null; created_at: string };

const MATCH: Record<Research["match"], { label: string; cls: string }> = {
  confirmed: { label: "Matched", cls: "bg-success-soft text-success" },
  likely: { label: "Likely match", cls: "bg-primary-soft text-ink" },
  unsure: { label: "Could be someone else", cls: "bg-warning-soft text-warning" },
};

function ResearchCard({ id, name }: { id: number; name: string }) {
  const [row, setRow] = useState<ResearchRow | null>(null);
  const [state, setState] = useState<"loading" | "idle" | "running" | "error">("loading");
  const [err, setErr] = useState<string | null>(null);
  const [more, setMore] = useState(false);

  const run = useCallback(
    async (trigger: "auto" | "manual") => {
      setState("running");
      setErr(null);
      const r = await fetch(`/api/people/${id}/research`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ trigger }) })
        .then((r) => r.json())
        .catch(() => ({ ok: false, error: "Network error" }));
      if (r.ok) (setRow(r.research ?? null), setState("idle"));
      else (setErr(r.error), setState("error"));
    },
    [id],
  );

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    fetch(`/api/people/${id}/research`)
      .then((r) => r.json())
      .then((j) => {
        if (!live) return;
        setRow(j.research ?? null);
        if (j.running) return void setState("running");
        setState("idle");
        // Only after the panel has stayed open a moment, so stepping through a list with j/k costs nothing.
        if (!j.research && j.autoLeft > 0) timer = setTimeout(() => live && void run("auto"), 2500);
      })
      .catch(() => live && setState("idle"));
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [id, run]);

  if (state === "loading") return null;
  if (state === "running" && !row)
    return (
      <div className="mb-3 rounded-xl border border-border-soft bg-surface px-4 py-3">
        <p className="text-xs font-semibold text-muted">Looking up {name} on the web…</p>
        <div className="mt-2 flex flex-col gap-1.5">
          <div className="h-2.5 w-3/4 animate-pulse rounded bg-surface-hover" />
          <div className="h-2.5 w-full animate-pulse rounded bg-surface-hover" />
          <div className="h-2.5 w-5/6 animate-pulse rounded bg-surface-hover" />
        </div>
      </div>
    );
  if (!row)
    return (
      <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-dashed border-border px-4 py-2.5">
        <p className="text-xs text-muted">{err ?? `No research on ${name} yet.`}</p>
        <button type="button" className={btn} onClick={() => run("manual")}>
          Research {name}
        </button>
      </div>
    );

  const r = row.data;
  const m = MATCH[r.match] ?? MATCH.unsure;
  const section = (title: string, items: string[]) =>
    items.length > 0 && (
      <div className="min-w-0">
        <h4 className="text-[10.5px] font-semibold uppercase tracking-wider text-dim">{title}</h4>
        <ul className="mt-1 flex flex-col gap-1">
          {items.map((x, i) => (
            <li key={i} className="flex gap-1.5 text-[13px] leading-snug text-ink">
              <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-dim" />
              <span className="min-w-0">{x}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <div className="mb-3 rounded-xl border border-border-soft bg-surface px-4 py-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-semibold text-ink">{r.headline}</p>
          <p className={`mt-1 text-[13px] leading-relaxed text-ink ${more ? "" : "line-clamp-3"}`}>{r.summary}</p>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${m.cls}`} title={r.match_note}>
          {m.label}
        </span>
      </div>
      {more && (
        <div className="mt-3 flex flex-col gap-3">
          {r.match !== "confirmed" && r.match_note && <p className="text-xs text-muted">{r.match_note}</p>}
          {r.company && (
            <p className="text-[13px] text-ink">
              <span className="font-semibold">{r.company.name}</span>
              {r.company.about ? <span className="text-muted">: {r.company.about}</span> : null}
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {section("Background", r.background)}
            {section("With you", r.with_ishaan)}
          </div>
          {section("Things to bring up", r.talking_points)}
          {r.links.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {r.links.map((l) => (
                <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="max-w-[240px] truncate rounded-full border border-border px-2 py-0.5 text-[11px] text-ink hover:border-primary">
                  {l.label} ↗
                </a>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-dim">
        <button type="button" onClick={() => setMore(!more)} className="font-semibold text-primary hover:underline">
          {more ? "Less" : "More"}
        </button>
        <span>
          Researched {dayLabel(row.created_at)}
          {row.searches != null ? ` · ${row.searches} search${row.searches === 1 ? "" : "es"}` : ""}
          {row.cost_usd != null ? ` · $${row.cost_usd.toFixed(2)}` : ""}
        </span>
        <button type="button" disabled={state === "running"} onClick={() => run("manual")} className="hover:text-ink disabled:opacity-60">
          {state === "running" ? "Refreshing…" : "Refresh"}
        </button>
        {err && <span className="text-destructive">{err}</span>}
      </div>
    </div>
  );
}

// ---- Events together -------------------------------------------------------------

const EVENT_STATE: Record<string, { label: string; cls: string }> = {
  checked_in: { label: "Came", cls: "bg-success-soft text-success" },
  approved: { label: "Going", cls: "bg-primary-soft text-ink" },
  pending_approval: { label: "Requested", cls: "bg-warning-soft text-warning" },
  waitlist: { label: "Waitlist", cls: "bg-warning-soft text-warning" },
  invited: { label: "Invited", cls: "bg-surface-hover text-muted" },
  declined: { label: "Declined", cls: "bg-surface-hover text-dim line-through" },
};

function EventsTogether({ events }: { events: Membership[] }) {
  if (!events.length) return null;
  const today = new Date().toISOString().slice(0, 10);
  const when = (e: Membership) => e.event_date ?? e.ref_id.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? "";
  const sorted = [...events].sort((a, b) => when(b).localeCompare(when(a)));
  const came = events.filter((e) => e.state === "checked_in").length;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline gap-2">
        <h4 className="text-[10.5px] font-semibold uppercase tracking-wider text-dim">Events together</h4>
        <span className="text-[11px] text-dim">
          {events.length} · came to {came}
        </span>
      </div>
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {sorted.map((e) => {
          const st = EVENT_STATE[e.state ?? ""] ?? { label: e.state ?? "", cls: "bg-surface-hover text-muted" };
          const date = e.event_date ?? e.ref_id.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
          const dt = date ? new Date(`${date}T12:00:00`) : null;
          const upcoming = Boolean(date && date >= today);
          return (
            <a
              key={e.ref_id}
              href={`/events/${encodeURIComponent(e.ref_id)}`}
              title={e.name ?? ""}
              className={`flex w-[230px] shrink-0 items-center gap-2.5 rounded-lg border bg-surface px-2.5 py-2 hover:border-primary ${upcoming ? "border-primary" : "border-border-soft"}`}>
              <div className={`flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-md ${upcoming ? "bg-primary text-surface" : "bg-canvas text-ink"}`}>
                {dt ? (
                  <>
                    <span className="text-[9.5px] font-semibold uppercase leading-none tracking-wide">{dt.toLocaleDateString("en-US", { month: "short" })}</span>
                    <span className="text-[17px] font-semibold leading-tight">{dt.getDate()}</span>
                  </>
                ) : (
                  <svg viewBox="0 0 20 20" className="h-5 w-5 text-dim" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
                    <rect x="3" y="4.5" width="14" height="12" rx="2" />
                    <path d="M3 8.5h14M7 3v3M13 3v3" />
                  </svg>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-[12px] font-medium leading-snug text-ink">{e.name ?? e.ref_id}</p>
                <span className={`mt-0.5 inline-block rounded-full px-1.5 py-px text-[10px] font-semibold ${st.cls}`}>
                  {e.state === "approved" && !upcoming ? "Registered" : st.label}
                  {dt && dt.getFullYear() !== new Date().getFullYear() ? ` · ${dt.getFullYear()}` : ""}
                </span>
              </div>
            </a>
          );
        })}
      </div>
    </div>
  );
}
