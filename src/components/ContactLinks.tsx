"use client";

import { useState } from "react";
import { liUrl } from "@/lib/constants";

const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
const href = (url: string) => (/^https?:\/\//.test(url) ? url : `https://${url}`);

// Email (click to copy), LinkedIn (or a LinkedIn search when no profile is saved) and website for one person.
// Clicks never open the side panel.
export function ContactLinks({ name, company, email, linkedin, website, full = false }: { name?: string | null; company?: string | null; email?: string | null; linkedin?: string | null; website?: string | null; full?: boolean }) {
  const [copied, setCopied] = useState(false);
  const li = liUrl(linkedin);
  // No saved profile: a people search on their name and company is one click from the right person.
  const find = !li && name && !name.includes("@") ? `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent([name, company].filter(Boolean).join(" "))}` : null;
  if (!email && !li && !find && !website) return null;
  const copy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!email) return;
    navigator.clipboard
      .writeText(email)
      .then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))
      .catch(() => {});
  };
  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 ${full ? "text-xs" : "text-[11px]"}`} onClick={(e) => e.stopPropagation()}>
      {email && (
        <button type="button" onClick={copy} title="Copy email" className="min-w-0 truncate text-left text-ink hover:text-primary">
          {copied ? "Copied" : email}
        </button>
      )}
      {li && (
        <a href={li} target="_blank" rel="noreferrer" className="shrink-0 font-semibold text-primary hover:underline">
          {full ? `linkedin.com/in/${linkedin} ↗` : "LinkedIn ↗"}
        </a>
      )}
      {find && (
        <a href={find} target="_blank" rel="noreferrer" className="shrink-0 text-primary hover:underline">
          Find on LinkedIn ↗
        </a>
      )}
      {website && (
        <a href={href(website)} target="_blank" rel="noreferrer" className="shrink-0 text-muted hover:text-ink hover:underline">
          {host(website)} ↗
        </a>
      )}
    </div>
  );
}
