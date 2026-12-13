# Contacts hub: a Claude agent system for outreach and follow-ups

This is the code behind the system I run my own business's outreach on. It keeps about 63,000 contacts in one place, syncs email, calendar and campaign data on a schedule, has Claude label every inbound email, drafts follow-ups, and holds every message in an approval queue until I send it.

It is my own product, not client work. This public copy is taken from the private repository (60 commits since November 14, 2026, all mine). Data, keys, contact lists and a client's project names are removed; addresses in the config are examples.

## How it fits together

- **MCP server** (`src/app/api/mcp/route.ts`). About 50 tools over Streamable HTTP, so Claude Code, the Claude app or any MCP client can search people, read follow-ups, save drafts, tick items, schedule sends and work client workspaces. Bearer token auth. Tools that send email say so in their description and act only on named items.
- **Scheduler** (`src/lib/scheduler.ts`, started from `src/instrumentation.ts`). A quick pass every 10 minutes (new replies, Gmail, calendar) and a full pass every 2 hours.
- **Claude as a classifier** (`src/lib/classify.ts`). Every inbound email is labelled once (real reply, not interested, unsubscribe, auto-reply, bounce, moved, later), 25 per call. Only real replies move a contact's status.
- **Approval queue** (`src/lib/ready.ts`, rules in `src/lib/followup-config.ts`). Builds the day's due follow-ups by lane and cadence, drafts them from templates, and lints every draft before it can send (`src/lib/ready-lint.ts`: no dashes, the right sign-off for the mailbox, no repeated notes). Nothing sends on a timer unless I scheduled that message; scheduled sends re-check the thread and cancel if it changed.
- **Drafting** (`src/lib/draft.ts`). Claude drafts replies with my writing rules in the prompt.
- **Data rules** (`src/lib/people.ts`, `scripts/qa.ts`). Identity matching that stops my own addresses or a colleague's reply from merging two people, with a QA script that checks it after every import.
- **Skills** (`skills/`). `followups` drives the approval queue through the MCP server each morning: it drafts replies for people waiting on me, groups everything, and sends only what I approve. `events` runs sponsor and venue outreach for an event series, keeping its own workspace current.

## Stack

Next.js, TypeScript, SQLite (`node:sqlite`), MCP TypeScript SDK, Claude API, Gmail and Calendar APIs, Instantly and Apollo APIs. Deployed on Railway.

## Running it

`npm install`, then `LOCAL_OPEN=1 npm run dev` (port 4966). It starts with an empty database; the importers in `scripts/` and the drop zone on the Connections page load data. Sending needs your own keys in `.env.local`.

Ishaan Das, TechBrig
