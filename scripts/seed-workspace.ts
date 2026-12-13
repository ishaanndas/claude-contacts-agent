// Load a workspace from claude-brain/workspaces/<ws>/ (people.json, items.json, *.md) into the
// local DB, or print the JSON for the MCP ws_import tool with --json.
//   node --experimental-strip-types scripts/seed-workspace.ts client [--json]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb } from "../src/lib/db.ts";
import { importWorkspace, type WsImport } from "../src/lib/workspace.ts";

const ws = process.argv[2] ?? "client";
const dir = join(process.cwd(), "..", "claude-brain", "workspaces", ws);
if (!existsSync(dir)) throw new Error(`No folder ${dir}`);
const read = (f: string) => readFileSync(join(dir, f), "utf8");
const PROJECT: Record<string, string> = { "project-alpha": "alpha", "project-beta": "beta", "project-gamma": "gamma" };
const data: WsImport = {
  people: existsSync(join(dir, "people.json")) ? JSON.parse(read("people.json")) : [],
  items: existsSync(join(dir, "items.json")) ? JSON.parse(read("items.json")) : [],
  docs: readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => {
      const body = read(f);
      const slug = f === "README.md" ? "readme" : f.replace(/\.md$/, "");
      const title = slug === "readme" ? "Overview" : (/^#\s+(.*)/m.exec(body)?.[1] ?? slug);
      return { slug, title, body, project: PROJECT[slug] ?? null };
    }),
};
if (process.argv.includes("--json")) console.log(JSON.stringify(data));
else console.log(importWorkspace(getDb(), ws, data));
