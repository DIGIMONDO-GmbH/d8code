# Host capacity

Many parallel chats, scheduled runs, delegated tasks and pipeline steps can overload one machine. Host capacity lets an environment decide when a new turn may start. It never stops a turn that is already running. To stop all agent work at once, [pause the environment](#pause-the-environment).

## Turn it on

Choose **Settings → Threads → Host capacity**. The settings belong to one environment, so a remote host enforces its own; the section appears when a single environment is selected and its server supports it. Both are off by default.

- **Pace new turns by host load** holds new turns while the host's memory is critically low. While memory is elevated or the CPU is busy, it starts one new turn every 30 seconds.
- **Limit running turns** sets a hard limit, from 1 to 64. A new turn waits while that many turns are running.

The section shows how many turns are running and how many are waiting. On mobile (both the React Native and the Nitro app), the same controls are on the server's Threads settings page.

## What waiting looks like

A turn that waits shows as **Queued** in the thread list, with a static indicator. Its queue item says why: waiting for a free slot (n/N running), or waiting for the host. On the web and desktop it sits above the composer; on mobile, open the queue from the thread. Waiting turns start on their own, oldest first, when a slot frees, memory recovers or the pacing gap passes.

- **Start now** starts the turn anyway, ignoring the limit. Only you can do this. Agents cannot skip the limit.
- **Remove** cancels the waiting turn.

While any turn waits, a pill in the sidebar (and a card on the mobile Home screen) lists the waiting threads.

## What counts

Only turns that are preparing, starting or running count. A new thread or pipeline step counts while its workspace is prepared and is checked against the limit just before it starts, so the count can briefly exceed the limit while several workspaces are prepared at once. A turn that waits for your answer or approval is still running and holds its slot. A turn that is blocked waiting for another thread or a delegated task does not count, so a parent waiting on a queued child cannot deadlock. When the wait returns, the turn counts again, even if that briefly puts the count above the limit. New turns then wait until it drops below.

Steering a running turn, interrupting, and stopping are never held back. Neither are one-shot jobs such as thread titles and commit messages.

Capacity settings never stop a running turn. To stop one that is overloading the host, interrupt it, or pause the environment.

## Pause the environment

**Pause** stops all agent work on one environment until you **Resume**: every chat, delegated task and pipeline step, including their background commands and subagents. Running turns are stopped in the middle, so files may be half changed. You are asked to confirm first. Terminals and dev servers you started yourself keep running.

Use the pause button in the sidebar footer, the command palette, or **Settings → Threads**; on web and desktop you can also give **Environment: Pause or resume agents** a keyboard shortcut. On mobile, use the control on the Home screen or the server's Threads settings. With several environments connected you choose which one.

While an environment is paused:

- New messages, scheduled tasks, webhooks and agent requests are accepted and wait as **Environment paused**. Nothing can be started early.
- Running pipeline runs show **Paused**. Their own **Resume** does not start work; resume the environment.
- Interrupted chats show **Paused**. A message you send to one replaces the automatic "continue" when you resume.

**Resume** continues what the pause interrupted, then works through what queued, within your capacity settings. Chats you stopped, archived, settled, snoozed or deleted in the meantime stay that way, as do pipeline runs you had paused yourself. A question or approval that was open when you paused is discarded, and the agent may ask again. A scheduled task that came due several times runs once; every webhook delivery runs.

Agents can pause an environment when you ask them to. That stops the agent too, so resume from the app, or ask an agent on another environment linked with Full access.

Resume before you go back to an older server version, which does not know about the pause.
