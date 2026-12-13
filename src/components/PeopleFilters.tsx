"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { STATUSES, WHO } from "@/lib/constants";
import { input } from "./Page";

export function PeopleFilters({ campaigns, tags = [] }: { campaigns: { id: string; name: string; leads: number }[]; tags?: { id: string; label: string; n: number }[] }) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const [q, setQ] = useState(sp.get("q") ?? "");

  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp.toString());
    if (v) n.set(k, v);
    else n.delete(k);
    n.delete("more");
    router.replace(`${path}?${n}`, { scroll: false });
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
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, email, title" className={`${input} w-full sm:w-72`} />
      <select aria-label="Campaign" value={sp.get("campaign") ?? ""} onChange={(e) => set("campaign", e.target.value)} className={`${sel} sm:max-w-64`}>
        <option value="">Any campaign</option>
        {campaigns.filter((c) => c.leads > 0).map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} ({c.leads.toLocaleString()})
          </option>
        ))}
      </select>
      <select aria-label="Industry" value={sp.get("tag") ?? ""} onChange={(e) => set("tag", e.target.value)} className={sel}>
        <option value="">Any industry</option>
        {tags.filter((t) => t.n > 0).map((t) => (
          <option key={t.id} value={t.id}>
            {t.label} ({t.n.toLocaleString()})
          </option>
        ))}
      </select>
      <select aria-label="Status" value={sp.get("status") ?? ""} onChange={(e) => set("status", e.target.value)} className={sel}>
        <option value="">Any status</option>
        {STATUSES.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
      <select aria-label="Who" value={sp.get("who") ?? ""} onChange={(e) => set("who", e.target.value)} className={sel}>
        <option value="">Anyone</option>
        {WHO.map((w) => (
          <option key={w} value={w}>
            {w}
          </option>
        ))}
      </select>
    </div>
  );
}
