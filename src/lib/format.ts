export function ago(iso: string | null | undefined) {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  if (s < 86400 * 365) return `${Math.floor(s / 86400 / 30)}mo ago`;
  return `${Math.floor(s / 86400 / 365)}y ago`;
}

export function day(iso: string | null | undefined) {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? iso + "T12:00:00Z" : iso);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export const CHANNEL: Record<string, string> = { email: "Email", instantly: "Email", linkedin: "LinkedIn", gmail: "Gmail", note: "Note" };

// "Replied 2d ago on Email" / "Emailed 5d ago"
export function lastContact(p: { last_in_at: string | null; last_out_at: string | null; last_channel: string | null }) {
  const inAt = p.last_in_at || "";
  const outAt = p.last_out_at || "";
  if (!inAt && !outAt) return null;
  const ch = CHANNEL[p.last_channel || ""] || "";
  if (inAt > outAt) return { text: `They wrote ${ago(inAt)}`, sub: ch, waiting: true };
  return { text: `You wrote ${ago(outAt)}`, sub: ch, waiting: false };
}
