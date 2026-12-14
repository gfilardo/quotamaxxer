# Quotamaxxer

A macOS terminal dashboard and CLI for turning project backlogs into reviewed Git changes. The scheduler uses signed-in coding CLIs and leaves separate branches for human review.

## Start here

Use Node.js 24+ with native TypeScript support, npm and Git. From this checkout run

```sh
npm ci
./quotamaxxer doctor
./quotamaxxer init
open -e ~/.quotamaxxer/config.json
./quotamaxxer scan --local
./quotamaxxer
```

For a global command, run `npm link` from the checkout. The TypeScript entry point runs directly without a build step. Keep the checkout in place.

**Choose trusted roots before an AI scan.** The default is `["~/code"]`. You can start with one project, for example `["~/code/gf-notebook"]`. The scanner checks each root even if it is itself a Git repository, direct children, and projects inside one level of grouping directories. `exclude` contains directory names. A repository needs at least one commit.

The offline preview reads local files without invoking providers. It lists potential task lines, not every excerpt the model will see. **A normal scan sends selected documentation and source excerpts to the configured AI providers**, including uncommitted documentation. Use only projects you can share with them. File filters cannot detect all secrets. Agent CLIs may also store prompts and outputs. Check your account, permissions and billing settings before unattended use.

## Dashboard

Run `./quotamaxxer` in a terminal. The overview shows queue counts, provider status and recent activity. Use Tab or 1–8 for Overview, Projects, Backlog, Agents, Worktrees, Review, Settings and Quota. The Agents view tails the selected worker's output. Settings displays the configuration path. Edit the JSON file to change future runs.

| Keys | Action |
| --- | --- |
| ↑ ↓, Enter, Esc | Select, open or scroll through details, return |
| s, D, r | Start standard discovery, deep discovery or run now in the background |
| p | Pause or re-enable work |
| a, ! | Approve a held task or raise priority to P0 |
| x, t, d | Cancel, retry, or mark reviewed work merged |
| y | Confirm the pending action |
| q | Exit the dashboard. Background workers continue |

## Command line

```sh
quotamaxxer                         # run the Terminal User Interface
quotamaxxer usage                   # quota windows and routing history
quotamaxxer scan --quick            # offline preview, alias for --local
quotamaxxer scan --deep             # inspect a disposable project copy
quotamaxxer scan --dry-run          # list changes without writing state or calling AI
quotamaxxer scan                    # incremental AI discovery
quotamaxxer scan --full             # reconcile all eligible inputs
quotamaxxer memory                  # indexed files and tasks per project
quotamaxxer memory gf-notebook      # stored notes and task sources
quotamaxxer history                 # scan and task timeline
quotamaxxer history TASK_ID         # trace a single requirement
quotamaxxer scan --refresh          # reassess even unchanged snapshots
quotamaxxer backlog
quotamaxxer approve TASK_ID
quotamaxxer prioritize TASK_ID
quotamaxxer run --now               # ignore hours, scan and implement
quotamaxxer run --now --backlog-only # use existing backlog without rescanning
quotamaxxer status
quotamaxxer pause
quotamaxxer resume
quotamaxxer cancel TASK_ID
quotamaxxer retry TASK_ID
quotamaxxer review
quotamaxxer done TASK_ID            # after manually merging the work
```

Plain `run` respects the configured hours. The old `--force` alias still works. A pause stops current agent process groups and blocks new runs, including forced runs. Resume clears the pause flag. Start a new run to continue immediately or wait for the next scheduled check. A fresh agent sees the partial files on the same branch. In-memory conversation state is lost. After a hard crash check for orphan processes before restarting.

## Quota and routing

Run `quotamaxxer usage` to check availability, remaining percentages, reset times and recent decisions. Use `--history` for recent samples or `--cached` to avoid provider calls. No inference request is needed for usage checks. The Quota view refreshes while open. Measurements are cached for up to 15 minutes. A passed reset time invalidates that window. Explicit backend blocks persist until a fresh reading clears them.

| Provider | Measurement |
| --- | --- |
| Codex | Local app server, account/rateLimits/read, primary and secondary windows |
| Antigravity | agy usage --json, remaining fraction and reset by bucket |
| Claude Code | rate_limits from the Claude status line, when configured |

Claude Code can feed the importer from a status-line shell script. After capturing its stdin once, add this line and keep using the same JSON for your normal display. Provide the full executable path if needed.

```sh
input=$(cat)
printf '%s' "$input" | /absolute/path/to/quotamaxxer usage --claude-stdin
# Continue rendering the status line from "$input".
```

The importer only retains normalized quota samples. Claude may supply no limits before the first response. No hook is installed automatically. Run this with the same QM_HOME and account as the scheduler. Use `usage --cached` to verify the result.

The default strategy is **adaptive**. Add the following fields to your config to customize it. Example model names are placeholders and must be replaced with actual CLI model IDs or omitted. Existing configuration files inherit missing defaults.

```json
{
  "routing": {
    "strategy": "adaptive",
    "preferredProvider": "auto",
    "preferences": { "discovery": "claude", "complex": "codex" },
    "models": {
      "codex": { "complex": "YOUR_CODEX_MODEL_ID" },
      "antigravity": { "discovery": "YOUR_AGY_MODEL_ID" }
    },
    "quotaGroups": { "YOUR_AGY_MODEL_ID": "BUCKET_ID_FROM_USAGE" },
    "preferExpiringQuota": true,
    "daytimeReservePercent": 20,
    "requireKnownQuota": false,
    "crossProviderReview": true
  },
  "deepScanIntervalDays": 0
}
```

Roles are `discovery`, `deep`, `implementation`, `complex` (large or high-risk work) and `review`. Unspecified models use CLI defaults. For Antigravity the most restrictive measured bucket applies unless the selected model has a quotaGroups mapping. A model override sends --model to the CLI.

- All strategies skip missing, signed-out, busy, cooling or blocked providers. The reserve applies before dispatch to the lowest remaining percentage across applicable windows. It does not stop work already running. Unknown quota is eligible by default. Set `requireKnownQuota` to true to exclude it.
- Adaptive routing weighs remaining capacity, proximity to reset, role preference and recent success. Unknown capacity gets a fixed fallback score. Priority for expiring capacity can favor 45% resetting in two hours over 80% resetting next week. Equal scores rotate.
- `preferred` chooses the preferred provider when eligible and rotates through alternatives. `round-robin` rotates without scoring. The role preference overrides the global preferredProvider.
- History retains up to 500 attempts overall and 200 quota samples per provider. Success measures usable CLI responses and edits, not engineering quality. Adaptive routing uses the latest 30 successes and failures for that provider, configured model and role. Different subscriptions' percentages are not equivalent token counts.

## Deep scans and independent review

`scan --deep` bypasses the analysis cache. The agent can inspect a disposable copy of up to 3,000 clean tracked code and documentation files (25 MB total, 300 KB per file), the regular discovery excerpts and 20 recent commit subjects. The copy excludes repository metadata and symlinks. The agent is instructed to inspect only. Claude receives Read, Glob and Grep tools for deep scans. A disposable directory does not isolate a provider from all other data on the machine. Use trusted providers and repositories.

Set `deepScanIntervalDays` to 7 to request a weekly deep scan on the next eligible discovery pass. Zero keeps deep scanning manual. AI-suggested work starts held, as do local-only and high-risk proposals. Inspect the proposal before approval.

When enabled, independent review sends up to 32,000 characters of changes, including eligible new files, to another configured provider after implementation. A reviewer works from an excerpt in a separate directory and cannot verify everything. If no other provider is available, review stays pending for a later run. Feedback appears in task details and `quotamaxxer review`. Human approval and merging remain separate. Set `routing.crossProviderReview` to false to prevent this additional sharing.

## Standard discovery and review

Discovery uses a temporary working directory. Codex receives a read-only sandbox flag, Claude receives an empty tool list, and Antigravity receives sandbox mode. The router chooses a provider for each project. A custom `discovery` mapping can override the non-interactive argument array for a provider. The prompt is appended as one argument. Use absolute paths or commands on PATH.

### Incremental project memory

The first standard scan after upgrading establishes a file index. Existing IDs and decisions carry over. Old tasks receive a baseline history entry. Earlier events cannot be reconstructed. Run `scan --dry-run` to estimate the work before starting. Batch counts are planned inputs, not exact provider calls.

- The scanner checks Git object IDs for committed files and hashes staged, unstaged and untracked non-ignored files. It skips symlinks, hidden paths, sensitive filename patterns and files above 500 KB. Unchanged content and identical file moves require no standard model call. The project path identifies the project.
- Documents, TODO/FIXME comments and linked implementation changes are compared using line fingerprints. The model receives changed passages, nearby lines, selected code context and prior task information. Large inputs are split into batches of up to 40 proposed tasks each. A failed scan keeps the previous project baseline. Validated partial batches can be reused on retry.
- Normalized titles and aliases preserve IDs. For more than 35 candidates, lexical similarity and, where available, local English word embeddings from macOS Natural Language via Swift rank possible matches. The agent can cite an existing ID when the wording changes. These matches are fallible. Check the history for ambiguous items. Semantic matching stays within one project.
- Missing evidence and suspected manual implementations trigger reassessment. Verify the work and use `done TASK_ID` to record completion or `approve TASK_ID` to put held work back on the queue. Completed and cancelled items stay closed. Additional scope can become a linked follow-up requiring approval.
- SQLite stores per-file metadata, up to 30 project notes, source associations and task history. Implementation prompts include selected notes, related decisions and the previous attempt. Stored history and logs can contain project text.
- Use `--full` or `--refresh` for a fresh reconciliation. Use `--deep` for broader investigation. These bypass ordinary incremental checks.

- High-risk proposals and tasks citing local changes start **held**. Approval allows a run using the task description. Uncommitted files are never copied into a worktree.
- Eligible tasks are **queued**. Dependencies must be marked **done** before dependent work starts. A rescan can update priorities or hold tasks again when inputs change.
- Each task runs in `~/.quotamaxxer/trees/TASK_ID` on branch `qm/TASK_ID`. A successful agent exit with changes means **review**. Check status, diffs, new files and tests yourself. Git worktrees share metadata and do not provide security isolation.
- Review output includes the branch, worktree, change statistics, untracked names, log path and final agent output. The runner does not merge or publish. After merging into the project checkout, mark the task done. Clean up worktrees manually when no longer needed.

## Overnight operation

Run `quotamaxxer install` to register the macOS user LaunchAgent. It checks every five minutes and at login. Keep the Mac awake and logged in. Use `quotamaxxer uninstall` to remove it. Reinstall after moving the checkout or changing the Node executable or PATH.

The default window runs from 23:00 to 07:00 local time. Set `start` and `end` in HH:MM format. Equal values allow all day. Workers stop and preserve edits when the window closes. Set `notify` to false to disable macOS notifications. A single scheduler owns the queue at a time.

`doctor` checks executable paths for Codex, Claude Code and Antigravity. It queries each enabled built-in CLI’s login status without a model request. It exits 1 for missing, signed-out or unverifiable built-in providers. Custom commands have no login probe. Use `doctor --paths-only` for executable checks alone. The scheduler skips confirmed signed-out providers. Unknown status leaves the provider eligible. The dashboard refreshes status every minute. A local login check cannot confirm token validity, quota or model access. Remove entries from `providers` to disable them. The runner selects eligible providers with at most one worker per provider. Set `parallel` to 3 to allow all three to implement work at once. The default is 2. Discovery runs sequentially before implementation.

Quota handling is best effort. Recognized limit messages trigger a provider cooldown and allow a different provider to continue the task. Unsuccessful exits and empty changes require retry. `cooldown_minutes` and `timeout_minutes` default to 60. The runner cannot guarantee full utilization, read exact subscription balances or prevent paid overages.

## State and development

`QM_HOME` overrides `~/.quotamaxxer`. Configuration, pause flag, SQLite state, review.md, worktrees, scheduler.log, discovery.log and task logs live there. Logs can contain private information. Existing Python state.json is imported once, preserving prior task IDs, worktrees and cooldowns. Reinstall old scheduled jobs to use the current Node path.

```sh
npm run check
npm test
```

Tests use temporary Git repositories, simulated providers and a stub launchctl. They require no AI account. The implementation uses strict TypeScript, Commander, Zod, Node SQLite, readline and the Node test runner.
