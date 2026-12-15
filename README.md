# Quotamaxxer

A macOS terminal dashboard and CLI for turning project backlogs into reviewed Git changes. The scheduler uses signed-in coding CLIs and leaves separate branches for human review.

## Start here

Use Node.js 24+ with native TypeScript support, npm and Git. From this checkout run

```sh
npm ci
./quotamaxxer doctor
./quotamaxxer init
open -e ~/.quotamaxxer/config.json
./quotamaxxer
```

On later visits, just run `./quotamaxxer` and press **`2`** to choose projects. See [Using the TUI](#using-the-tui) for the full workflow.

For a global command, run `npm link` from the checkout. The TypeScript entry point runs directly without a build step. Keep the checkout in place.

**Choose trusted roots before an AI scan.** The default is `["~/code"]`. You can start with one project, for example `["~/code/gf-notebook"]`. The scanner checks each root even if it is itself a Git repository, direct children, and projects inside one level of grouping directories. `exclude` accepts directory names and absolute repository paths. A repository needs at least one commit.

For an optional offline preview, run `./quotamaxxer scan --local`. It reads local files without invoking providers. It lists potential task lines, not every excerpt the model will see. **A normal scan sends selected documentation and source excerpts to the configured AI providers**, including uncommitted documentation. Use only projects you can share with them. File filters cannot detect all secrets. Agent CLIs may also store prompts and outputs. Check your account, permissions and billing settings before unattended use.

## Using the TUI

Open an interactive terminal at least 65 columns wide and 14 rows tall. Run `./quotamaxxer` from the checkout. If the dashboard was open during an update, press `q` and reopen it to load the new version.

**Quick start for one project** — Press `2`, then `n` to uncheck all listed projects. Use `↑` and `↓` to highlight the project you want and press `Space` to check it. Press `r`, then `y` to scan and start work now. Press `4` to watch progress.

### Choose projects before scanning

Press **`2`** to open **Projects**. This lists local Git repositories even before your first AI scan. **`[✓]` means included** and **`[ ]` means excluded**. Highlighting a row only moves the cursor. Scans and runs use **all checked projects**.

| Key in Projects | Action |
| --- | --- |
| `↑` / `↓` | Move between repositories |
| `Space` | Check or uncheck the highlighted repository |
| `n` | Uncheck all listed repositories |
| `a` | Check all listed repositories |

Selections save immediately by absolute path. They apply to the next standard or deep scan, manual run, scheduled run or backlog-only run. Unchecking a project preserves its tasks and history. Work already underway continues. Newly discovered repositories are included by default.

**Missing a project?** Press `7` to check the configuration path, roots and exclusions. Directory-name exclusions hide matching directories entirely. Edit the JSON file if needed, then press `2` to reload the list.

### Scan first or start now

These shortcuts work from any tab. Press **`y`** to confirm a scan, run or task action. Press `Esc` to cancel the prompt.

| Goal | Keys | What happens |
| --- | --- | --- |
| Inspect the backlog first | `s` then `y` | Scan for tasks without implementing them. Press `3` to inspect the results. |
| Look for additional work | `D` then `y` | Run a deep scan in a disposable copy. AI-suggested tasks start on hold. |
| Start work immediately | `r` then `y` | Scan and implement eligible tasks, even outside scheduled hours. No separate scan is needed. |

Wait for an active scan or run to finish before starting another. Use `4` to select an agent and follow its log. If a task is held, open `3`, select it, press `Enter` to read the details, then `a` and `y` to approve it.

### Navigate the dashboard

Press a number to jump to a view. Use `Tab` or `Shift+Tab` to cycle forward or backward. In task lists, press `Enter` to open details, `↑` / `↓` to scroll and `Esc` to return to the same selected task. Each task list remembers your selection when you switch tabs. Highlighted keys in brackets at the bottom show the available shortcuts.

| Key | View | What to look for |
| --- | --- | --- |
| `1` | Overview | Queue counts, provider status and recent activity |
| `2` | Projects | Repository checkboxes |
| `3` | Backlog | Task descriptions, dependencies and reasons for holds |
| `4` | Agents | Worker status and live output. “Scanning projects” means the provider is looking for tasks |
| `5` | Worktrees | Project, status, worktree and task. On narrow terminals, press `Enter` for the full path |
| `6` | Review | Completed changes, failed attempts and agent feedback |
| `7` | Settings | Configuration file path, project roots, hours and worker limits |
| `8` | Quota | Provider usage, reset times and routing history |

### Manage tasks and review changes

Select a task in Backlog, Worktrees or Review, then press the action key followed by `y`.

| Key | Action |
| --- | --- |
| `a` | Approve a held task and queue it. In **Projects**, this key enables all listed repositories immediately. |
| `!` | Raise priority to P0 |
| `k` | In Backlog, skip or unskip the selected task. The flag survives rescans and leaves dependencies blocked. |
| `w` | In Worktrees, remove a clean worktree and keep its branch. |
| `X` | In Worktrees, discard the worktree **including uncommitted edits, untracked and ignored files**. The branch and commits remain. |
| `x` | Cancel the selected task |
| `t` | Retry a failed, cancelled, paused or review task |
| `d` | Mark the task done after manually merging its changes |

Use `./quotamaxxer skip ID` or `./quotamaxxer unskip ID` to change the flag from the CLI. Skipped tasks remain visible with their underlying status. Unskipping a held task leaves it held.

Use `./quotamaxxer delete-tree ID` for clean worktrees. **`./quotamaxxer discard-tree ID --yes` permanently discards unsaved files.** Both commands preserve done tasks and cancel unfinished tasks so the scheduler won't recreate their trees. Retry checks out the retained branch. Running workers must finish or be cancelled first.

Press `6` and open a task with `Enter` to find its worktree and read the agent's output. Inspect the diff, run tests and merge the branch yourself. **`d` only updates the task status.**

### Pause, quit or run overnight

- **`p`** immediately pauses work and blocks new runs. Press `p` again to re-enable work, then `r` and `y` to continue immediately.
- **`q`** closes the dashboard. Background workers continue.
- **Leaving the TUI open does not start work at 23:00.** The `IN WINDOW` indicator means the current time falls within the configured hours. For automatic runs, use `./quotamaxxer install` once and keep your Mac awake and logged in. The [overnight scheduler](#overnight-operation) checks every five minutes and works with the TUI closed.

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

Run `quotamaxxer usage` to check availability, remaining percentages, reset times and recent decisions. Use `--history` for recent samples or `--cached` to avoid provider calls. No inference request is needed for usage checks. Press `8` to see individual limits and reset times. The Quota tab checks usage on entry and every minute while open. Measurements are cached for up to 15 minutes. A passed reset time invalidates that window. Explicit backend blocks persist until a fresh reading clears them.

| Provider | Measurement |
| --- | --- |
| Codex | Local app server, account/rateLimits/read, primary and secondary windows |
| Antigravity | agy usage --json, remaining fraction and reset by bucket |
| Claude Code | rate_limits from the Claude status line, when configured |

### Enable Claude quota reporting

Press **`8` → `c` → `y`** in the dashboard or run `./quotamaxxer claude-quota install`. This updates the user-level Claude Code status line in `~/.claude/settings.json` (or `CLAUDE_CONFIG_DIR`). It preserves an existing command or adds a compact remaining-quota display. Restart interactive Claude Code and use it normally. Check `./quotamaxxer usage --cached` or press `8` after Claude reports limits.

The status line sends five-hour and weekly readings to Quotamaxxer when Claude supplies them. It makes no extra model requests. Headless runs alone do not keep the readings fresh. After 15 minutes without updates the TUI shows `Unknown`. Rerun setup after moving the checkout, changing Node paths or switching `QM_HOME`. Run `./quotamaxxer claude-quota uninstall` to restore the previous status line.

For a custom integration, pipe Claude's status-line JSON to `./quotamaxxer usage --claude-stdin` instead of installing the wrapper.

The importer only retains normalized quota samples. Claude may supply no limits before the first response. Run this with the same QM_HOME and account as the scheduler. Use `usage --cached` to verify the result.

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
- Normalized titles and aliases preserve IDs. When a project has more than 35 prior tasks, Quotamaxxer ranks them by keyword overlap and matching source paths. The discovery model sees the top 35 and can reuse an existing ID when the wording changes. These matches are fallible. Check the history for ambiguous items. Semantic matching stays within one project.
- Missing evidence and suspected manual implementations trigger reassessment. Verify the work and use `done TASK_ID` to record completion or `approve TASK_ID` to put held work back on the queue. Completed and cancelled items stay closed. Additional scope can become a linked follow-up requiring approval.
- SQLite stores per-file metadata, up to 30 project notes, source associations and task history. Implementation prompts include selected notes, related decisions and the previous attempt. Stored history and logs can contain project text.
- Use `--full` or `--refresh` for a fresh reconciliation. Use `--deep` for broader investigation. These bypass ordinary incremental checks.

- High-risk proposals and tasks citing local changes start **held**. Approval allows a run using the task description. Uncommitted files are never copied into a worktree.
- Eligible tasks are **queued**. Dependencies must be marked **done** before dependent work starts. A rescan can update priorities or hold tasks again when inputs change.
- Each task runs in `~/.quotamaxxer/trees/TASK_ID` on branch `qm/TASK_ID`. A successful agent exit with changes normally means **review**. If the final response appears to ask for interactive approval, the task is marked **failed** and retains its edits. Select it and press `t` then `y` to retry. Check status, diffs, new files and tests yourself. Git worktrees share metadata and do not provide security isolation.
- Review output includes the branch, worktree, change statistics, untracked names, log path and final agent output. The runner does not merge or publish. After merging into the project checkout, mark the task done. Clean up worktrees manually when no longer needed.

## Unattended workers

Implementation runs use Claude Code `--permission-mode auto`, Antigravity `--mode auto --sandbox`, and Codex `--ask-for-approval never` with `workspace-write`. Exact previous defaults upgrade in memory when the process starts. Custom commands and discovery settings stay unchanged.

Automatic permission decisions can allow local project code to run without confirmation. Use trusted repositories. A provider can still deny commands or lack auto mode support. Workers are instructed to continue permitted work and report skipped checks. Review the test results before merging.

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
