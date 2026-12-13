import { getDb } from "@/lib/db";
import { viewer } from "@/lib/auth";
import { loadSharedEnv } from "@/lib/env";
import { buildQueue, saveDraft, sendReady, setChecked, setNote, skip, snooze, unhold } from "@/lib/ready";
import type { LaneId } from "@/lib/followup-config";
import { removeNote, saveNote, sendNotes } from "@/lib/event-notes";

export const maxDuration = 300;

// Ready to send: the page reads and changes the same rows the MCP tools do.
export async function GET(req: Request) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  const lane = new URL(req.url).searchParams.get("lane") as LaneId | null;
  return Response.json({ ok: true, ...buildQueue(getDb(), lane ? { lane } : {}) });
}

export async function POST(req: Request) {
  const v = await viewer();
  if (!v) return Response.json({ ok: false }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const db = getDb();
  const id = Number(b.id);
  try {
    switch (b.action) {
      case "save":
        return Response.json({ ok: true, ...saveDraft(db, id, String(b.text ?? ""), v.name || "Ishaan") });
      case "check":
        setChecked(db, id, Boolean(b.on));
        return Response.json({ ok: true });
      case "skip":
        return Response.json({ ok: true, ...skip(db, id, b.reason ?? null) });
      case "snooze":
        return Response.json({ ok: true, ...snooze(db, id, Number(b.days) || 7, b.reason ?? null) });
      case "note":
        return Response.json({ ok: true, ...setNote(db, id, String(b.note ?? ""), Boolean(b.needs_you), v.name || "Ishaan") });
      case "unhold":
        unhold(db, id);
        return Response.json({ ok: true });
      case "send": {
        // Only ever from the Send button: the ids Ishaan ticked, with the text on screen.
        loadSharedEnv();
        const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Boolean);
        if (!ids.length) return Response.json({ ok: false, error: "Nothing selected" }, { status: 400 });
        const results = await sendReady(db, { ids }, b.texts && typeof b.texts === "object" ? b.texts : {}, `${v.name || "Ishaan"} (page)`);
        return Response.json({ ok: true, results });
      }
      // Event guest notes (Ready to send > Event filter).
      case "note_save":
        return Response.json({ ok: true, note: saveNote(db, id, String(b.event), { draft: b.text ?? undefined, subject: b.subject ?? undefined, checked: b.on ?? undefined }, v.name || "Ishaan") });
      case "note_remove":
        removeNote(db, id, String(b.event));
        return Response.json({ ok: true });
      case "note_send": {
        // Only from a Send button: the named notes, with the text and subject on screen.
        loadSharedEnv();
        const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Boolean);
        if (!ids.length) return Response.json({ ok: false, error: "Nothing selected" }, { status: 400 });
        const results = await sendNotes(db, String(b.event), ids, `${v.name || "Ishaan"} (page)`, { texts: b.texts ?? {}, subjects: b.subjects ?? {} });
        return Response.json({ ok: true, results });
      }
      default:
        return Response.json({ ok: false, error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    return Response.json({ ok: false, error: String(e instanceof Error ? e.message : e) }, { status: 500 });
  }
}
