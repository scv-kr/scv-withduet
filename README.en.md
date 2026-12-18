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

Before upgrading, close all Duet MCP clients and task commands and back up `~/.scv-withduet/tasks.sqlite` securely. The first database open moves messages and activity into separate tables in one transaction. A failed migration rolls back. To downgrade, stop all clients and restore the backup. Changes made after the backup will be absent. When the one-time tool change notice appears on stderr, reconnect the Duet connector and start a new session.

Restart the local MCP client. An unpinned `github:scv-kr/scv-withduet` spec makes npx install the latest main commit on start, so every push to main reaches users at their next restart. A pinned spec stays on its commit or tag. Change `#<commit-sha>` or `#v<version>` to the new release and restart. Check the installed version with `grep '"version"' ~/.npm/_npx/*/node_modules/scv-withduet/package.json`.

## Permissions and logs

Restart the server after changing environment variables. Each switch defaults to off and accepts `1` or `true`.

| Switch | Effect |
| --- | --- |
| DUET_LOCK_REGISTRATION | Block new OAuth client registrations |
| DUET_ALLOW_CHECKS | Expose run_check for locally registered checks on edit tasks |
| DUET_ALLOW_SHELL | Expose run_command for remote command execution |

Ten failed approvals in a rolling five-minute window temporarily block approvals across the server. Audit events go to stderr. File tools filter sensitive names such as .env, .aws, .ssh, .scv-codegraph, *.pem and *.key. These filters do not sandbox commands. Only enable execution for trusted workspaces.

For local development run `npm ci` and `npm test`. Substitute `node dist/index.js` for the npx invocation when testing local edits.

## Work

Use assistant `duet` with task_create, task_list, task_get, task_wait, task_send, task_wake, task_cancel and session.

| Goal | Tool options |
| --- | --- |
| Recent tasks | Pass `{"summary":true,"limit":20}` to `task_list`. |
| Short receipts | Use `compact: true` with `task_create` and `task_wake` to omit the task body. |
| Claim or resume | Use `compact: true` with `get_assignment` to keep instructions and unread owner messages while omitting activity history. |
| Follow progress | Start with `task_get` and `compact: true`. Then pass `next_cursor` as `after` with `updates_only: true` for a summary and new history. Omit `updates_only` to read the full result. |
| Page through history | Each `task_get` page includes up to 32 messages. Set `activity_limit` from 1 to 500 to bound activity records. Continue with the next cursor while `more` is true. |

For example, call task_create with the following arguments.

```json
{"assistant":"duet","kind":"review","workspace":"/absolute/project","instructions":"Review the latest commit."}
```

By default the server clones origin into .scv-withduet/duet and reuses that checkout. Each new task fetches origin and fast-forwards a clean checkout; local changes keep it where it is, and the task activity says which. Duet can call git with action fetch to update origin/* during a task. Fetches go through a persistent bare mirror at .scv-withduet/mirror.git, outside the task workspace, so only new objects are downloaded. Fetch refuses a checkout whose local Git config holds keys other than core basics, remote.origin, branch tracking and user identity. Set workspace_exact to true to work directly in the supplied directory and skip automatic refresh and manual fetch. For migrated tasks, fetch requires both the managed clone path and an initial clone refresh record. Edit tasks can modify files there. Keep DUET_ALLOW_SHELL unset unless you intend to grant command execution.

A successful comment sets wake_delivered. Check `task_get` for results and the timestamps `wake_requested_at`, `wake_delivered_at` and `accepted_at`. After five minutes without acceptance, `stale_wake` becomes true. After acceptance, `delivery_to_claim_ms` shows the elapsed time since delivery. If wake_failed appears, check authentication, private repository access and PR state. Check the PR before using task_wake to avoid duplicates after a timeout. Attempts are spaced by at least 15 seconds per target. Only explicit rate-limit responses trigger one retry. No repository or PR is created on startup.
