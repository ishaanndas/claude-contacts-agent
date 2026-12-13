"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { input } from "./Page";

// Filters for Ready to send, the same controls as People: search, campaign, signer, type and order.
export function ReadyFilters({
  campaigns, signers, events = [], eventOnly = false,
}: { campaigns: { name: string; n: number }[]; signers: { name: string; n: number }[]; events?: { id: string; name: string; date: string | null; drafts: number }[]; eventOnly?: boolean }) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const [q, setQ] = useState(sp.get("q") ?? "");

  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp.toString());
    if (v) n.set(k, v);
    else n.delete(k);
    router.replace(`${path}${n.size ? `?${n}` : ""}`, { scroll: false });
  };

  // Search as you type, a beat after the last key.
  useEffect(() => {
    if (q === (sp.get("q") ?? "")) return;
    const t = setTimeout(() => set("q", q), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const sel = `${input} max-w-full py-1 text-xs`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, email" className={`${input} w-full sm:w-64`} />
      {events.length > 0 && (
        <select aria-label="Event" value={sp.get("event") ?? ""} onChange={(e) => set("event", e.target.value)} className={`${sel} sm:max-w-72`}>
          <option value="">Follow-ups (no event)</option>
          {events.map((ev) => (
            <option key={ev.id} value={ev.id}>
              Event: {ev.name.replace(/:.*$/, "")}{ev.date ? `, ${ev.date.slice(5)}` : ""} ({ev.drafts})
            </option>
          ))}
        </select>
      )}
      {!eventOnly && (
        <>
      <select aria-label="Campaign" value={sp.get("campaign") ?? ""} onChange={(e) => set("campaign", e.target.value)} className={`${sel} sm:max-w-64`}>
        <option value="">Any campaign</option>
        {campaigns.map((c) => (
          <option key={c.name} value={c.name}>
            {c.name} ({c.n})
          </option>
        ))}
      </select>
      <select aria-label="Signed by" value={sp.get("signer") ?? ""} onChange={(e) => set("signer", e.target.value)} className={sel}>
        <option value="">Any sender</option>
        {signers.map((s) => (
          <option key={s.name} value={s.name}>
            {s.name} ({s.n})
          </option>
        ))}
      </select>
      <select aria-label="Type" value={sp.get("type") ?? ""} onChange={(e) => set("type", e.target.value)} className={sel}>
        <option value="">Any type</option>
        <option value="restaurants">Restaurants</option>
        <option value="other">Not restaurants</option>
      </select>
      <select aria-label="Order" value={sp.get("sort") ?? "lane"} onChange={(e) => set("sort", e.target.value === "lane" ? "" : e.target.value)} className={sel}>
        <option value="lane">By lane</option>
        <option value="campaign">By campaign</option>
        <option value="newest">Latest reply</option>
        <option value="oldest">Oldest reply</option>
      </select>
        </>
      )}
    </div>
  );
}
