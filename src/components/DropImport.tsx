"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

export function DropImport() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ file: string; ok: boolean; text: string }[] | null>(null);

  async function send(files: FileList | null) {
    if (!files?.length) return;
    const fd = new FormData();
    for (const f of Array.from(files)) fd.append("files", f);
    setBusy(true);
    setOut(null);
    const r = await fetch("/api/import", { method: "POST", body: fd })
      .then((r) => r.json())
      .catch(() => ({ results: [{ file: "upload", ok: false, text: "Upload failed" }] }));
    setBusy(false);
    setOut(r.results ?? []);
    router.refresh();
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => (e.preventDefault(), setOver(false), send(e.dataTransfer.files))}
        className={`flex w-full flex-col items-center gap-1 rounded-xl border border-dashed px-4 py-6 text-center transition ${over ? "border-primary bg-primary-soft" : "border-border hover:border-primary"}`}>
        <span className="text-sm font-semibold text-ink">{busy ? "Importing…" : "Drop files here or click to choose"}</span>
        <span className="text-xs text-muted">LinkedIn data export (.zip), or Luma CSVs: the members export or any event's guest export</span>
      </button>
      <input ref={input} type="file" multiple accept=".zip,.csv,.json" className="hidden" onChange={(e) => send(e.target.files)} />
      {out && (
        <ul className="mt-2 flex flex-col gap-1 text-xs">
          {out.map((r, i) => (
            <li key={i} className={r.ok ? "text-success" : "text-destructive"}>
              {r.file}: {r.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
