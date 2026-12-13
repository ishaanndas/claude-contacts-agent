---
name: followups
description: Ishaan's daily follow-up run. Pulls every due follow-up from the contacts hub "Ready to send" queue, writes replies for the people waiting on him, shows him everything grouped and verbatim, and sends only what he approves. Use when Ishaan says /followups, "follow-ups", "what's due", "morning follow-ups", "show me the follow-ups", or "go" right after a follow-up list was shown.
---

# Daily follow-ups

This skill runs on the contacts hub (contacts.techbrig.co/ready) through its MCP server, `contacts`. The hub database is the single source of truth. Whatever is drafted, ticked, skipped, snoozed or sent here also shows in the app, and the reverse is true too. If the `contacts` tools are deferred, load them with ToolSearch (`+contacts ready`).

## Lanes (configured in the hub, not here)
- **Waiting on you:** they wrote last. There is no template; you write the reply.
- **Hot:** a reply to a direct-offer campaign, or someone we built a demo for. Due every 2 days, up to 6 touches.
- **Event:** a reply to a mixer or dinner invite. Due every 4 days, up to 4 touches, stopping on Dec 2.
- **Later:** monthly.

Cadence, wording, demo links and lane rules all live in `SP_Claude/contacts-hub/src/lib/followup-config.ts`. Change them there, not in this skill.

## Steps
1. **Pull the queue.** Call `ready_queue` with `full_thread: true` for the waiting lane, and the default for the rest.
2. **Write the replies for the waiting lane.** Read each thread and decide.
   - **Skip with no reply** (call `skip`): auto-replies, "thanks", "registered", unsubscribes, calendar notices, internal or system mail (Google Cloud, Resend, Railway), and my restaurant partner / No More notes.
   - **Write a real reply** for everyone else and save it with `save_draft` (`check: true`).
   - **Writing rules:** follow Ishaan's rules in `claude-brain/CLAUDE.md`. Short and plain. "I" when Ishaan signs, Sam may say "we". No em or en dashes. Never quote their own words back. No "Fair/Good question" openers. Never "nothing to sign".
   - **Links:** the dinner (Luma https://luma.com/ishaans-itx6, Wed Dec 2, 8pm, Tribeca, about ten people, no pitches), their demo link if they have one, and the right calendar: cal.com/ishaan-das/restaurant-intro for restaurants, calendly.com/ishaandas/30min otherwise.
   - **Questions only Ishaan can answer** (pricing, membership perks, Luma approvals, intros, anything client-specific): don't guess. Call `set_note` with `needs_you: true` and a one-line question. It shows in the app's Needs you band.
   - **Skips and snoozes:** pass a `reason` to `skip` / `snooze`, for example "registered for Dec 2" (20 days) or "old thread, nothing to answer" (60 days).
   - **Hot and event lanes:** check them for soft no's, replies that would reach the wrong person, and awkward company names. Fix with `save_draft`, untick with `check`, and explain with `set_note`.
   - **When the queue is ready:** call `mark_prepared`, then `queue_summary`. In unattended runs (scheduled or remote), send a PushNotification with counts only, for example "Follow-ups ready: 40 to send, 5 need you. contacts.techbrig.co/ready".
3. **Show Ishaan everything in one message**, grouped Waiting / Hot / Event:
   - each draft verbatim, with the person, company, step, mailbox, subject and CC;
   - the counts;
   - who was skipped and why, in one line each;
   - any lint flags;
   - Gmail threads: the hub sends these from the connected Gmail inbox, in the thread, like the rest. Only a Gmail thread in an inbox that is not connected is "copy only".
4. **Wait.** Nothing is sent until Ishaan says "go" or "send", for all of them or for named ones. This is his hard rule: show every draft verbatim and wait for send.
   - **Edits he asks for:** apply them with `save_draft`, then show the changed drafts again.
   - **Leaving people out:** untick them with `check` (`on: false`) or `skip`.
5. **Send.** Call `send_ready` with `all_checked: true`, or with the ids he named.
   - **Report** the per-item results, and flag any send whose recipient wasn't the person (the hub marks these in red).
   - **Copy-only items** (LinkedIn, or Gmail in an unconnected inbox): offer to create the Gmail drafts through Chrome, never the Gmail connector, which rewrites links.

## Notes
- The hub replies to the person's latest received email in Instantly, from that email's mailbox. It never replies to our own message, because that once sent 58 emails to our own inboxes.
- If `ready_queue` shows nothing due in a lane, say so in one line. Don't invent follow-ups outside the queue.
- New wording that should become standard goes into the config's templates. Edit the hub's `followup-config.ts`, deploy with `railway up --detach` from `SP_Claude/contacts-hub`, and tell Ishaan.
