import type { DatabaseSync } from "node:sqlite";
import { now, plain, transaction } from "./db.ts";

// Action items from call recaps (Fireflies, Read AI, Gemini notes, Otter, Fathom). The recaps
// arrive by email; a Claude run reads them and files each call here with its action items.
// One list per workspace: "techbrig" for ishaan@techbrig.co calls, "client" for Client's projects.
export const ACTION_WORKSPACES = ["techbrig", "client"] as const;
export const isActionWorkspace = (ws: string) => (ACTION_WORKSPACES as readonly string[]).includes(ws);

export const TOOLS: Record<string, string> = { fireflies: "Fireflies", readai: "Read AI", gemini: "Gemini notes", otter: "Otter", fathom: "Fathom" };

export type Meeting = {
  id: number; workspace: string; source: string; tool: string | null; title: string; held_at: string | null; project: string | null;
  attendees: string | null; summary: string | null; link: string | null; created_at: string; updated_at: string;
};
export type MeetingAction = {
  id: number; meeting_id: number; workspace: string; owner: string | null; mine: number; text: string; due: string | null;
  status: "open" | "done" | "dropped"; note: string | null; created_at: string; done_at: string | null;
};
export type MeetingInput = {
  source: string; tool?: string | null; title: string; held_at?: string | null; project?: string | null; attendees?: string | null;
  summary?: string | null; link?: string | null;
  actions?: { owner?: string | null; mine?: boolean; text: string; due?: string | null }[];
};

// Files a call and adds its action items. Re-filing the same recap updates the call and adds
// only new items, so a ticked item never comes back.
export function upsertMeeting(db: DatabaseSync, ws: string, m: MeetingInput) {
  return transaction(db, () => {
    const t = now();
    const cur = db.prepare("select id from meetings where workspace = ? and source = ?").get(ws, m.source) as { id: number } | undefined;
    let id = cur?.id;
    if (id) {
      db.prepare(
        `update meetings set tool = coalesce(?, tool), title = ?, held_at = coalesce(?, held_at), project = coalesce(?, project),
         attendees = coalesce(?, attendees), summary = coalesce(?, summary), link = coalesce(?, link), updated_at = ? where id = ?`,
      ).run(m.tool ?? null, m.title, m.held_at ?? null, m.project ?? null, m.attendees ?? null, m.summary ?? null, m.link ?? null, t, id);
    } else {
      id = Number(
        db.prepare("insert into meetings (workspace, source, tool, title, held_at, project, attendees, summary, link, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?)")
          .run(ws, m.source, m.tool ?? null, m.title, m.held_at ?? null, m.project ?? null, m.attendees ?? null, m.summary ?? null, m.link ?? null, t, t).lastInsertRowid,
      );
    }
    let added = 0;
    const ins = db.prepare("insert into meeting_actions (meeting_id, workspace, owner, mine, text, due, created_at) values (?,?,?,?,?,?,?) on conflict (meeting_id, text) do nothing");
    for (const a of m.actions ?? []) {
      if (!a.text?.trim()) continue;
      added += Number(ins.run(id, ws, a.owner ?? null, a.mine ? 1 : 0, a.text.trim(), a.due ?? null, t).changes);
    }
    return { id, created: !cur, added };
  });
}

export function setActionStatus(db: DatabaseSync, ws: string, ids: number[], status: MeetingAction["status"], note?: string | null) {
  const st = db.prepare("update meeting_actions set status = ?, done_at = ?, note = coalesce(?, note) where id = ? and workspace = ?");
  for (const id of ids) st.run(status, status === "open" ? null : now(), note ?? null, id, ws);
}

export type Show = "mine" | "all" | "done";

// Calls newest first, each with the action items that match `show`. Calls with none are left out.
export function actionList(db: DatabaseSync, ws: string, show: Show = "mine", project?: string) {
  const meetings = plain<Meeting>(db.prepare("select * from meetings where workspace = ? order by coalesce(held_at, created_at) desc").all(ws));
  const actions = plain<MeetingAction>(db.prepare("select * from meeting_actions where workspace = ? order by id").all(ws));
  const keep = (a: MeetingAction) => (show === "done" ? a.status !== "open" : a.status === "open" && (show === "all" || a.mine === 1));
  return meetings
    .filter((m) => !project || m.project === project)
    .map((m) => ({ ...m, actions: actions.filter((a) => a.meeting_id === m.id && keep(a)) }))
    .filter((m) => m.actions.length);
}

export function actionCounts(db: DatabaseSync, ws: string) {
  const r = db.prepare(
    `select sum(status = 'open' and mine = 1) mine, sum(status = 'open') open, count(distinct meeting_id) calls,
       (select max(coalesce(held_at, created_at)) from meetings where workspace = ?) last
     from meeting_actions where workspace = ?`,
  ).get(ws, ws) as { mine: number | null; open: number | null; calls: number; last: string | null };
  return { mine: r.mine ?? 0, open: r.open ?? 0, calls: r.calls, last: r.last };
}

// Recaps already filed, so a run can skip them.
export function meetingSources(db: DatabaseSync, ws: string, sinceDays = 30) {
  const since = new Date(Date.now() - sinceDays * 864e5).toISOString();
  return (db.prepare("select source from meetings where workspace = ? and coalesce(held_at, created_at) >= ?").all(ws, since) as { source: string }[]).map((r) => r.source);
}
