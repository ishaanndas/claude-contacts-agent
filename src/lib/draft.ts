import Anthropic from "@anthropic-ai/sdk";
import type { DatabaseSync } from "node:sqlite";
import { personDetail } from "./queries.ts";
import { newPart } from "./text.ts";

// Ishaan's standing writing rules for anything a prospect or client reads.
const SYSTEM = `You draft short replies for Ishaan Das, who runs TechBrig, an AI adoption firm in New York. The draft goes into a text box; Ishaan edits and sends it himself.

Write the way he writes:
- First person singular ("I"), never "we".
- Short: usually two to five sentences. Plain, warm, direct. No fluff, no sales language.
- No em dashes or en dashes anywhere. No exclamation marks.
- Never quote the person's own words back to them. Refer to what they did or asked instead.
- Never open with "Fair question", "Good question", "Great question" or "Saw".
- Never say "nothing to sign".
- Ishaan does not do phone calls. If a conversation is the next step, suggest a quick chat or meeting, or offer a time, but never offer to call.
- Do not invent facts, numbers, clients, links, dates or commitments that are not in the context. If something is needed that you do not know, leave a short placeholder in square brackets, like [time].
- Answer what they actually asked. If they replied "send", send what was promised and keep it to one line of context.
- No subject line. Start with "Hi <first name>," on its own line, then the message, then a sign-off line with only the sender's first name.

Return only the message text.`;

export async function draftReply(db: DatabaseSync, personId: number, opts: { channel: string; instruction?: string; current?: string }) {
  const d = personDetail(personId);
  if (!d) throw new Error("Person not found");
  const p = d.person;

  // Reply as whoever the thread went out from (Sam's campaigns sign as Sam).
  const last = [...d.touches].reverse().find((t) => t.channel === "email" && t.data);
  const mailbox = last ? JSON.parse(last.data!).mailbox : null;
  const box = mailbox ? (db.prepare("select name from mailboxes where email = ?").get(mailbox) as { name: string | null } | undefined) : undefined;
  const signer = opts.channel === "instantly" && box?.name ? box.name.split(" ")[0] : "Ishaan";

  const convo = d.touches
    .filter((t) => !(t.data && JSON.parse(t.data).auto))
    .slice(-25)
    .map((t) => `[${t.at.slice(0, 10)} · ${t.channel} · ${t.dir === "out" ? `${signer === "Ishaan" ? "Ishaan" : "Us"} said` : `${p.first_name || p.full_name} said`}]${t.subject ? ` Subject: ${t.subject}` : ""}\n${newPart(t.body).slice(0, 1500)}`)
    .join("\n\n");
  const camps = d.memberships.filter((m) => m.kind === "campaign").map((m) => m.name).filter(Boolean);
  const events = d.memberships.filter((m) => m.kind === "event").map((m) => `${m.name} (${m.state})`);
  const extra = p.extra ? JSON.parse(p.extra) : {};

  const context = [
    `Person: ${p.full_name}${p.title ? `, ${p.title}` : ""}${p.company ? ` at ${p.company}` : ""}${p.location ? ` (${p.location})` : ""}`,
    p.email ? `Email: ${p.email}` : "",
    `Status: ${p.status}`,
    p.note ? `Ishaan's note: ${p.note}` : "",
    camps.length ? `Campaigns they were in: ${camps.join("; ")}` : "",
    events.length ? `Events: ${events.slice(0, 8).join("; ")}` : "",
    extra.working_on ? `Told us at an event: ${extra.working_on}` : "",
    `Channel for this reply: ${opts.channel === "linkedin" ? "LinkedIn message" : "email reply in the same thread"}`,
    `Sign as: ${signer}`,
    `Today: ${new Date().toISOString().slice(0, 10)}`,
    "",
    "Conversation so far (oldest first):",
    convo || "(no messages yet; this is the first message)",
    "",
    opts.instruction ? `What Ishaan wants this message to say: ${opts.instruction}` : "Write the natural next reply.",
    opts.current ? `His current draft, to improve rather than replace:\n${opts.current}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const client = new Anthropic();
  const res = await client.beta.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium" },
    system: SYSTEM,
    messages: [{ role: "user", content: context }],
  });
  if (res.stop_reason === "refusal") throw new Error("The model declined to draft this one");
  const text = res.content
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("")
    .trim();
  // Belt and braces for the house rules.
  return text.replace(/\s*[—–]\s*/g, ", ").replace(/!/g, ".");
}
