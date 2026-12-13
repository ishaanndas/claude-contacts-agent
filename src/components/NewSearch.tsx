"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { btnPrimary, input } from "./Page";

const split = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

// One line: who, where, and optional keywords. Free search; nothing is enriched here.
export function NewSearch({ initial }: { initial?: string }) {
  const router = useRouter();
  const [titles, setTitles] = useState("");
  const [where, setWhere] = useState("New York, US");
  const [kw, setKw] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const title = [titles || "Anyone", where && `in ${where}`, kw && `· ${kw}`].filter(Boolean).join(" ");
    const r = await fetch("/api/apollo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, params: { titles: split(titles), locations: split(where), keywords: kw || undefined, per_page: 100 } }),
    }).then((r) => r.json());
    setBusy(false);
    if (r.searchId) router.push(`/searches/${r.searchId}`);
    else setErr(r.error || "Search failed");
  }

  return (
    <form onSubmit={run} className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-2">
      <input className={`${input} min-w-0 flex-1 basis-48`} placeholder="Titles, e.g. Operating Partner, Managing Director" value={titles} onChange={(e) => setTitles(e.target.value)} />
      <input className={`${input} w-40`} placeholder="Location" value={where} onChange={(e) => setWhere(e.target.value)} />
      <input className={`${input} w-40`} placeholder="Keywords" value={kw} onChange={(e) => setKw(e.target.value)} />
      <button className={btnPrimary} disabled={busy}>
        {busy ? "Searching…" : "Search Apollo"}
      </button>
      {err && <p className="w-full px-1 text-xs text-destructive">{err}</p>}
    </form>
  );
}
