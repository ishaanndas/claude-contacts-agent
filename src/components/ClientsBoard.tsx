"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { liUrl } from "@/lib/constants";
import { lastContact } from "@/lib/format";
import { btn, btnPrimary, input } from "./Page";

type Client = {
  id: number;
  name: string;
  status: string;
  website: string | null;
  note: string | null;
  people: { id: number; full_name: string; title: string | null; email: string | null; linkedin: string | null; client_role: string | null; last_in_at: string | null; last_out_at: string | null; last_channel: string | null }[];
};

const post = (url: string, body: unknown, method = "POST") =>
  fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());

export function ClientsBoard({ clients }: { clients: Client[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [adding, setAdding] = useState<number | null>(null);
  const [contact, setContact] = useState({ name: "", email: "", linkedin: "", role: "" });

  async function addClient(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    await post("/api/clients", { name });
    setName("");
    router.refresh();
  }
  async function addContact(e: React.FormEvent, clientId: number) {
    e.preventDefault();
    if (!contact.name.trim()) return;
    await post("/api/people", { ...contact, client_id: clientId });
    setContact({ name: "", email: "", linkedin: "", role: "" });
    setAdding(null);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      <form onSubmit={addClient} className="flex gap-2 rounded-xl border border-dashed border-border bg-surface px-3 py-2">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a client" className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-dim focus:outline-none" />
        <button className={btnPrimary} disabled={!name.trim()}>
          Add
        </button>
      </form>
      {clients.map((c) => (
        <div key={c.id} id={`client-${c.id}`} className="scroll-mt-6 rounded-xl border border-border bg-surface">
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-3">
            <div className="min-w-0">
              <span className="text-sm font-semibold text-ink">{c.name}</span>
              {c.note && <span className="ml-2 text-xs text-muted">{c.note}</span>}
            </div>
            <select
              aria-label="Client status"
              defaultValue={c.status}
              onChange={async (e) => (await post("/api/clients", { id: c.id, status: e.target.value }, "PATCH"), router.refresh())}
              className={`rounded bg-transparent text-xs font-semibold ${c.status === "active" ? "text-success" : "text-muted"}`}>
              <option value="active">Active</option>
              <option value="paused">Paused</option>
              <option value="past">Past</option>
            </select>
          </div>
          <ul className="mt-2 border-t border-border-soft">
            {c.people.map((p) => {
              const lc = lastContact(p);
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-0.5 border-b border-border-soft px-4 py-2 text-sm last:border-0">
                  <span className="min-w-0 flex-1 truncate font-medium text-ink">
                    {p.full_name}
                    {(p.client_role || p.title) && <span className="ml-2 text-xs font-normal text-muted">{p.client_role || p.title}</span>}
                  </span>
                  <span className="select-all text-xs text-muted">{p.email}</span>
                  <span className="text-xs text-muted">{lc?.text ?? ""}</span>
                  {p.linkedin && (
                    <a href={liUrl(p.linkedin)!} target="_blank" rel="noreferrer" className="text-xs font-bold text-primary">
                      in
                    </a>
                  )}
                </li>
              );
            })}
            {adding === c.id ? (
              <li>
                <form onSubmit={(e) => addContact(e, c.id)} className="flex flex-wrap gap-2 px-4 py-2">
                  <input autoFocus className={`${input} w-40`} placeholder="Name" value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} />
                  <input className={`${input} w-48`} placeholder="Email" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} />
                  <input className={`${input} w-48`} placeholder="LinkedIn URL" value={contact.linkedin} onChange={(e) => setContact({ ...contact, linkedin: e.target.value })} />
                  <input className={`${input} w-32`} placeholder="Role" value={contact.role} onChange={(e) => setContact({ ...contact, role: e.target.value })} />
                  <button className={btnPrimary}>Save</button>
                  <button type="button" className={btn} onClick={() => setAdding(null)}>
                    Cancel
                  </button>
                </form>
              </li>
            ) : (
              <li>
                <button type="button" onClick={() => setAdding(c.id)} className="w-full px-4 py-2 text-left text-xs font-semibold text-primary hover:bg-surface-hover">
                  + Add contact
                </button>
              </li>
            )}
          </ul>
        </div>
      ))}
    </div>
  );
}
