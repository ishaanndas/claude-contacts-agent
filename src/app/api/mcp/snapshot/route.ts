import { DatabaseSync } from "node:sqlite";
import { readFileSync, rmSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getDb } from "@/lib/db";

export const maxDuration = 300;

// A gzipped copy of the database for working on the app locally against real data.
// Same token as the MCP endpoint. Gmail tokens are removed from the copy.
export async function GET(req: Request) {
  const token = process.env.MCP_TOKEN;
  const url = new URL(req.url);
  const ok = token ? req.headers.get("authorization") === `Bearer ${token}` || url.searchParams.get("key") === token : process.env.NODE_ENV !== "production";
  if (!ok) return new Response("Unauthorized", { status: 401 });
  const path = join(tmpdir(), `hub-snapshot-${Date.now()}.db`);
  try {
    getDb().exec(`vacuum into '${path}'`);
    const copy = new DatabaseSync(path);
    copy.exec("delete from mail_accounts");
    copy.close();
    const gz = gzipSync(readFileSync(path));
    return new Response(gz, { headers: { "content-type": "application/gzip", "content-disposition": "attachment; filename=hub.db.gz" } });
  } finally {
    rmSync(path, { force: true });
  }
}
