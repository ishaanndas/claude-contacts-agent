import { getDb } from "@/lib/db";
import { viewer } from "@/lib/auth";
import { importFile } from "@/lib/importers";
import { dedupeByNameCompany } from "@/lib/people";
import { loadOwnAddresses } from "@/lib/instantly";

export const maxDuration = 300;

// Files dropped on the Connections page: LinkedIn export zip/CSVs, Luma member or guest CSVs.
export async function POST(req: Request) {
  if (!(await viewer())) return Response.json({ ok: false }, { status: 403 });
  const form = await req.formData();
  const db = getDb();
  loadOwnAddresses(db);
  const results: { file: string; ok: boolean; text: string }[] = [];
  for (const f of form.getAll("files")) {
    if (!(f instanceof File)) continue;
    try {
      results.push({ file: f.name, ok: true, text: importFile(db, f.name, new Uint8Array(await f.arrayBuffer())) });
    } catch (e) {
      results.push({ file: f.name, ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }
  const merged = dedupeByNameCompany(db);
  db.prepare("insert into app_state (key, value) values ('files_imported_at', ?) on conflict (key) do update set value = excluded.value").run(new Date().toISOString());
  return Response.json({ ok: true, results, merged });
}
