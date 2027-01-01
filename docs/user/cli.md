# CLI reference (`t3`)

The `t3` command runs and manages T3 Code servers, background services, remote access, threads, workflows, and diagnostics. Run `t3 --help` or `t3 <command> --help` for full flags.

See [Install T3 Code](./install.md#command-line) for installation (`curl -fsSL https://t3.codes/install.sh | sh`, `irm https://t3.codes/install.ps1 | iex`, or `npx t3@latest`).

## Running and connecting

| Command                  | Description                                                                                                                                                                   |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t3 [path]` / `t3 start` | Start a foreground server and open the web app (optionally in a project directory).                                                                                           |
| `t3 serve`               | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                                                                  |
| `t3 app [path]`          | Open a directory as a project/thread in the running desktop app.                                                                                                              |
| `t3 up`                  | Interactive setup for LAN access plus background service (`--lan`, `--no-lan`). `--yes` asks nothing and keeps the current settings; on a new machine LAN access stays off.   |
| `t3 status`              | Show how other devices can reach this host, including the public URL and tunnel state (`--json`).                                                                             |
| `t3 pair`                | Generate a one-time pairing URL / QR code. Uses the public URL when set; `--tailscale` wins over it, `--local` forces the direct LAN or loopback address (`--scope <scope>`). |

## Background service and updates

| Command               | Description                                                                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t3 service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `t3 update [version]` | Update `t3` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                                    |
| `t3 install`          | Install this version as the `t3` command. To install the background service, run `t3 service install`.                                              |
| `t3 uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.t3/userdata` and `service.env`).                                        |

## Threads, projects, and workflows

| Command       | Description                                                                                                                                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t3 thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--local`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-t3-thread). |
| `t3 project`  | Manage projects on the host (e.g. `t3 project add <path> --track <folder>`).                                                                                                                                                                                |
| `t3 workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                                      |

## Environments, auth, themes, and policy

| Command          | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t3 environment` | Name this environment on every device (`t3 environment name "Big Box"`, `--reset`), set its [public URL](./expose-host.md) (`public-url <url>`; `--clear` turns public access off), start a [tunnel helper](./expose-host.md) (`tunnel <tailscale-funnel\|zrok\|ngrok\|cloudflared>`, `--name` for zrok or ngrok, `--port` for Funnel; `tunnel off` removes only the tunnel), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `t3 auth`        | Manage pairing codes and sessions (`pairing create`, `session list/revoke/issue`).                                                                                                                                                                                                                                                                                                                                                                                              |
| `t3 jira`        | Set up and inspect the [Jira agent](./jira-agent.md) (`setup`, `status`, `disconnect`).                                                                                                                                                                                                                                                                                                                                                                                         |
| `t3 theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                                                                                                                                                                                                                                                                                                             |
| `t3 policy`      | Validate, inspect, sign, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                                                                                                                                                                                                                                                                                                                         |

## Team hub

A hub is a D8 Code server on a machine your team owns, where each person can read only the threads
they were given. It never runs an agent and links to no other environment. Members reach it over `https`,
a [Tailscale](./remote-access.md) address, or plain `http` on the same machine or a private LAN
address, where others on that network can read the traffic. Whoever runs the hub machine can read
everything on it.

This version controls who may read what. The app does not list a hub's shared threads yet, and a
thread link you paste yourself does not open them.

Run these on the hub machine. `t3 hub on` stops that server from running agents, so don't use it on
your everyday machine.

| Command         | Description                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `t3 hub on`     | Turn hub mode on (`off` to turn it off). Restart the server to apply it. A policy that turns linked environments off refuses it.                                   |
| `t3 hub status` | Show the saved setting and whether the running server is a hub.                                                                                                    |
| `t3 hub member` | `add <name>` and `code <name>` print a one-time pairing code (needs hub mode on; lasts 5 minutes, or `--ttl 1h`); `list` shows members and links; `remove <name>`. |
| `t3 hub access` | `set <thread> <name> --role owner\|member\|follower`, `remove <thread> <name>`, `list <thread>`. All roles can read; a thread has at most one owner.               |

A member links their machine with the code and read-only access: under **Settings → Environments →
Linked environments**, choosing **Read only**, or with
`t3 environment link <hub address> --pairing-code <code> --access read-only`. A hub refuses any other
access without using up the code. Agents on the member's machine cannot use the link.

A new code for the same person links another machine, or links again, with the same access. It does
not cancel earlier unused codes. `t3 hub member remove <name>` cancels their codes and ends their
links and access for good. To end one machine's link only, run `t3 auth session revoke <session-id>`,
with the ID from `t3 hub member list --json`.

Only a member's code links a machine to a hub. Don't give members a code or pairing URL from
`t3 pair`, `t3 auth pairing create`, the server's startup output or **Sharing & access**: it signs
them in as a full client that reads every thread. **Connect to interact** under a hub's thread asks for
such a code, so it isn't for members.

`t3 thread list --project <path>` shows thread IDs. Access covers one thread, not its forks or
subagent threads, but a fork includes the messages from before it was forked.

Before downgrading a hub to an older version, revoke its links: older versions let them read every
thread. On a server that has been used before, check `t3 auth session list` for clients you don't
want there.

## Diagnostics and maintenance

| Command            | Description                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `t3 doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `t3 browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `t3 browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `t3 trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `t3 triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the T3 triage playbook.                    |
| `t3 feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
