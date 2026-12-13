"use client";

import { useEffect } from "react";
import type { FollowRow } from "@/lib/queries";
import { ago, CHANNEL } from "@/lib/format";
import { newPart } from "@/lib/text";
import { setPanelOrder, useOpenPerson } from "./PersonPanel";
import { StatusSelect } from "./PeopleList";
import { ContactLinks } from "./ContactLinks";
import { Avatar } from "./Avatar";

export function FollowList({ rows, kind, empty }: { rows: (FollowRow & { meeting_at?: string; meeting_title?: string | null })[]; kind: "waiting" | "nudge" | "upcoming"; empty: string }) {
  const openPerson = useOpenPerson();
  useEffect(() => setPanelOrder(rows.map((r) => r.id)), [rows]);
  if (!rows.length) return <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted">{empty}</p>;
  return (
    <ul className="overflow-hidden rounded-xl border border-border bg-surface">
      {rows.map((p) => {
        const said = newPart(p.last_said).replace(/\s+/g, " ").slice(0, 180);
        const camp = p.campaigns?.split(";;")[0]?.split("|")[0];
        return (
          <li key={p.id} className="border-b border-border-soft last:border-0">
            <div
              role="button"
              tabIndex={0}
              onClick={() => openPerson(p.id)}
              onKeyDown={(e) => e.key === "Enter" && openPerson(p.id)}
              className="flex cursor-pointer items-start gap-3 px-4 py-3 hover:bg-surface-hover">
              <Avatar name={p.full_name} url={p.photo_url} size={40} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-[15px] font-semibold text-ink">{p.full_name}</span>
                  <span className="truncate text-xs text-muted">{[p.title, p.company].filter(Boolean).join(" · ")}</span>
                </div>
                <ContactLinks name={p.full_name} company={p.company} email={p.email} linkedin={p.linkedin} website={p.website} />
                {kind === "upcoming" ? (
                  <p className="mt-0.5 text-[13px] text-ink">{p.meeting_title}</p>
                ) : (
                  <p className="mt-0.5 line-clamp-2 text-[13px] text-ink">
                    <span className="text-dim">{kind === "waiting" ? "They said: " : "Last from them: "}</span>
                    {said || p.last_subject || "(no text)"}
                  </p>
                )}
                <p className="mt-0.5 truncate text-[11px] text-dim">
                  {CHANNEL[p.last_channel || ""] ?? "Email"}
                  {camp ? ` · ${camp}` : ""}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <div className={`text-xs font-semibold ${kind === "waiting" ? "text-warning" : kind === "upcoming" ? "text-primary" : "text-ink"}`}>
                  {kind === "upcoming"
                    ? new Date(p.meeting_at!).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
                    : kind === "waiting"
                      ? `They wrote ${ago(p.last_in_at)}`
                      : `You wrote ${ago(p.last_out_at)}`}
                </div>
                {kind === "nudge" && (
                  <div className="text-[11px] text-dim">
                    {p.nudges} message{p.nudges === 1 ? "" : "s"} since their reply
                  </div>
                )}
                <div className="mt-1" onClick={(e) => e.stopPropagation()}>
                  <StatusSelect id={p.id} value={p.status} />
                </div>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
