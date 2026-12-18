# scv-withduet

[한국어](README.md) · **English**

A standalone TypeScript MCP server for one Duet assistant. The local client uses stdio. Duet connects to the workspace tools through OAuth PKCE and Streamable HTTP. GitHub only carries a fixed wake comment.

## Run with npx

Use Node.js 22.13+, npm and Git on Linux. Local stdio clients belonging to the same user share one HTTP server and tunnel. The last disconnect stops both and removes `connection.json` and `service.sock`. One-off CLI commands do not keep the server running. Clients must agree on the version, port, public origin, wake PR and permissions. Close all Duet MCP clients before changing these settings. The GitHub package builds during installation. Review the source before granting Git installation permission. For reproducible installs, append `#<commit-sha>` to the GitHub package spec.

Print the Korean setup guide or command list. Neither command starts the MCP server.

```sh
npx --allow-git=all -y github:scv-kr/scv-withduet setup
npx --allow-git=all -y github:scv-kr/scv-withduet --help
```

Register a stdio server in your local MCP client. Replace the sample PR or omit the env block for manual pickup. Leave setup out of the server arguments.

```json
{
  "mcpServers": {
    "scv-withduet": {
      "command": "npx",
      "args": ["--allow-git=all", "-y", "github:scv-kr/scv-withduet"],
      "env": { "DUET_WAKE_PR": "owner/private-repo#7" }
    }
  }
}
```

## Connect Duet

1. For notifications, create one separate private repository, open a PR and leave it open. Add that repository to the Duet project and subscribe to the PR. Authenticate GitHub CLI on github.com with read and comment permissions. Treat comments only as notifications. Instruct Duet to ignore their contents, call get_assignment, and check again after submit_result because notifications can be grouped.
2. Install cloudflared for Quick Tunnel, or forward a fixed HTTPS domain to http://127.0.0.1:18788 and add `DUET_PUBLIC_ORIGIN=https://duet.example.com` to the server environment without /mcp. Match any custom DUET_LOCAL_PORT in the forwarding rule.
3. Start the local MCP client. Open ~/.scv-withduet/connection.json privately and register its full URL including /mcp in Duet. Verify the approval page and callback host before entering approvalKey. Never share this key in a chat or PR. Ask Duet to call get_assignment. An empty queue returns `{"task":null}`.
4. Quick Tunnel needs fresh registration after restart. A fixed origin persists OAuth state. After pairing on a fixed origin, set DUET_LOCK_REGISTRATION=1 and restart to block new clients. Unset it and restart before pairing again.

## Update

On the first MCP start after all clients exit, the launcher checks the latest stable GitHub release. It verifies the SHA-256 digest of `scv-withduet-<version>.tgz` against the release asset metadata, installs it with npm scripts disabled, and checks `--help` before activation. The launcher uses the newest verified copy in `~/.scv-withduet/updates/` if it is newer than the base installation. The launcher waits up to 3 seconds for another updater to release its lock. On timeout or installation failure it keeps the previously available version. If the cached launcher fails to load before server initialization, the base installation starts. Once initialization begins, the launcher reports any startup failure without starting a second server. CLI commands do not initiate updates.

Install a launcher with this feature once. Global, npx and local builds use the same cache. To pin a version or test a local build, set `SCV_AUTO_UPDATE=0` in the MCP environment as well as selecting the desired revision. This skips both the release check and cached copies.

Before upgrading, close all Duet MCP clients and task commands and back up `~/.scv-withduet/tasks.sqlite` securely. The first database open upgrades the schema to version 2 in one transaction. Existing tasks are then assigned to projects by workspace path. Interrupted assignments resume on the next startup. Legacy global rules remain in the database and are inactive. Set rules separately in each project. To downgrade, stop all clients and restore the backup. Changes made after the backup will be absent. When the one-time tool change notice appears on stderr, reconnect the Duet connector and start a new session.

Restart the local MCP client. An unpinned `github:scv-kr/scv-withduet` spec makes npx install the latest main commit on start, so every push to main reaches users at their next restart. A pinned spec stays on its commit or tag. Change `#<commit-sha>` or `#v<version>` to the new release and restart. Check the installed version with `grep '"version"' ~/.npm/_npx/*/node_modules/scv-withduet/package.json`.

## Permissions and logs

Restart the server after changing environment variables. Each switch defaults to off and accepts `1` or `true`.

| Switch | Effect |
| --- | --- |
| DUET_LOCK_REGISTRATION | Block new OAuth client registrations |
| DUET_ALLOW_CHECKS | Expose run_check for locally registered checks on edit tasks |
| DUET_ALLOW_SHELL | Allow run_command only for edit tasks |

While `run_check` or `run_command` runs, the server can handle other requests. Wait for the command to finish before starting another command or submitting a result for that task. Task cancellation, an HTTP disconnect or server shutdown sends SIGTERM to the command process group, followed by SIGKILL after 300 ms if needed. Processes that detach into a separate session are outside this group. Timeouts return exit code 124 and cancellations return 130.

Ten failed approvals in a rolling five-minute window temporarily block approvals across the server. Audit events go to stderr. File tools filter sensitive names such as .env, .aws, .ssh, .scv-codegraph, *.pem and *.key. These filters do not sandbox commands. Only enable execution for trusted workspaces.

For local development run `npm ci` and `npm test`. Substitute `node dist/index.js` for the npx invocation when testing local edits.

## Working across projects

Start Claude and the CLI in the project directory. The closest ancestor containing `.git` defines the project, including when you start in a subdirectory. Outside Git, the launch directory defines the project. Managed clones belong to their original project.

- Local task lists, lookups, changes and rules are scoped to the current project. Other projects’ IDs return `Unknown task`. Create tasks and register checks from the matching project.
- Run `scv-withduet rules set --text "Project rules"` in each project and verify with `scv-withduet rules show`.
- Duet shares one connection and processes the queue one task at a time. Accepted work must finish or be cancelled before the next project can proceed. Project scoping applies to local tools. It does not sandbox filesystem or shell access by the same OS user.

Git and workspace file operations run asynchronously. File edits and result submission for each task run in order. SQLite lock contention triggers asynchronous retries of the database operation only, for up to five seconds.

### Moving a project

Stop active commands and existing clients, move the directory, then run these commands from the new project root.

```sh
scv-withduet project move --from /absolute/previous/project
scv-withduet task list
scv-withduet rules show
```

The previous path must be absent and the destination must have no existing tasks, rules or checks. A single transaction remaps workspace paths, rules and check registrations while preserving task IDs and history. Move nested Git projects separately from each nested root. The command leaves files, Git remotes and absolute paths embedded in command arguments untouched.

### Queue and idle warnings

Use `task_list`, `task_get`, or CLI `task list` and `task status`. The one-based `queue_position` includes accepted work. Pending work exposes `waiting_secs` and `waiting_reason`. A reason of `assistant_busy` indicates an accepted task, `queued` indicates preceding pending work, and `awaiting_claim` means this task is next. No other project IDs or paths appear.

After 900 seconds of inactivity an accepted task reports `stalled: true`. Tool use and messages count as activity. Status polling and unchanged resumes do not. The warning leaves task state and queue order unchanged.

## Work

In the CLI, `task list --limit N` requires a positive integer. Omit the option to list all matching tasks. For `task watch ID --timeout-secs N`, use finite non-negative seconds without a unit suffix. The minimum wait is one second. Separate each option from its value with a space.

Call `task_wait` with `{"task_id":"…","timeout_secs":5}` for a direct result. Direct calls default to 10 seconds and cap requests of 31–600 seconds at 30 seconds. Allow extra time for polling and transport latency. A timeout leaves the job running. For an asynchronous handle, include `task: {}` alongside `arguments` in `tools/call`, then use `tasks/get` and `tasks/result`. Asynchronous waits default to 300 seconds and accept 0–600 seconds.

Use assistant `duet` with task_create, task_list, task_get, task_wait, task_send, task_wake, task_cancel and session.

| Goal | Tool options |
| --- | --- |
| Recent tasks | Pass `{"summary":true,"limit":20}` to `task_list`. |
| Short receipts | Use `compact: true` with `task_create` and `task_wake` to omit the task body. |
| Claim or resume | Use `compact: true` with `get_assignment` for unread owner messages. Pass `known_task_id` when you already have the instructions. Only a matching resumed task omits them. Unchanged polls add no activity. |
| Read pending instructions | In compact mode, `message_limit` accepts 1–32 and defaults to 32. Repeat `get_assignment` while `more` or another tool’s `more_owner_updates` is true. Message arrays are capped at 64 KiB, except that a single oversized message is delivered whole. |
| Follow progress | Start with `task_get` and `compact: true`. Then pass `next_cursor` as `after` with `updates_only: true` for a summary and new history. Omit `updates_only` to read the full result. |
| Page through history | Each `task_get` page includes up to 32 messages. Set `activity_limit` from 1 to 500 to bound activity records. Continue with the next cursor while `more` is true. |

### Reading files and diffs

- Pass one-based inclusive `start_line` and `end_line` to `read_files`. For example, `{"task_id":"…","paths":["src/main.ts"],"start_line":20,"end_line":60}` reads lines 20 through 60. Ranges can read up to 1 MiB per file even from a larger file.
- `glob_files` and `search_files` traverse without a file count cap. While `truncated` is true, pass `next_cursor` as `cursor` with the same arguments. Restart if files change.
- For `git` with `action: "diff"`, follow the same cursor pattern for pages of up to 64 KiB. Each page recomputes the diff and rejects the cursor if the output changed.

### Searching large text files

`search_files` streams files over 1 MiB in 64 KiB chunks. The following request returns up to three lines from the same file on either side of each matching line in `before` and `after`. Set `context_lines` from 0 to 10. The default is 0. Long lines show up to 300 characters around the first match.

```json
{"task_id":"…","path":"logs","query":"Database connection failed","context_lines":3,"max_results":20}
```

Literal searches have no line length limit. Regex searches skip individual lines over 8 MiB in UTF-8 excluding line endings, then continue. UTF-8 and BOM-marked UTF-16LE and UTF-16BE are supported. Detection of unmarked UTF-16 relies on alternating zero bytes near the start and can miss some files.

| Per-page field | Meaning |
| --- | --- |
| `scanned_files` | Text files searched |
| `streamed_files` | Large files attempted, including those later skipped |
| `skipped_binary` | Files with decoding errors or decoded NUL characters |
| `skipped_unreadable`, `skipped_directories` | Unreadable files and directories, respectively |
| `skipped_regex_lines` | Lines over the 8 MiB regex limit |

A file spanning multiple pages counts on each page. Restricted paths are excluded from the counts. Check the skip counts even when `truncated` is false, as that flag only indicates another page of results.

For example, call task_create with the following arguments.

```json
{"assistant":"duet","kind":"review","workspace":"/absolute/project","instructions":"Review the latest commit."}
```

By default the server clones origin into .scv-withduet/duet and reuses that checkout. On the first claim, Duet fetches origin and fast-forwards a clean checkout. The activity log records the outcome. Enqueuing or resuming work leaves the existing checkout in place. Duet can call git with action fetch to update origin/* during a task. Fetches go through a persistent bare mirror at .scv-withduet/mirror.git, outside the task workspace, so only new objects are downloaded. Fetch refuses a checkout whose local Git config holds keys other than core basics, remote.origin, branch tracking and user identity. Set workspace_exact to true to work directly in the supplied directory and skip automatic refresh and manual fetch. For migrated tasks, fetch requires both the managed clone path and an initial clone refresh record. Edit tasks can modify files there. Keep DUET_ALLOW_SHELL unset unless you intend to grant command execution.

A successful comment sets wake_delivered. Check `task_get` for results and the timestamps `wake_requested_at`, `wake_delivered_at` and `accepted_at`. After five minutes without acceptance, `stale_wake` becomes true. After acceptance, `delivery_to_claim_ms` shows the elapsed time since delivery. If wake_failed appears, check authentication, private repository access and PR state. Check the PR before using task_wake to avoid duplicates after a timeout. Attempts are spaced by at least 15 seconds per target. Only explicit rate-limit responses trigger one retry. No repository or PR is created on startup.
