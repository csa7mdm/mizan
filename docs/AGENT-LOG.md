# The work log

One local log of what your coding agents did: your request, the files they changed, the checks they ran and how those ended.

## Set it up

```bash
npm install -g mizan-os
mizan connect
```

For scripts: `mizan connect --agents claude,codex,antigravity --hooks`. Add `--dry-run` to preview and `--remove` to undo. Mizan adds and removes only its own lines, and keeps a dated copy of each settings file it changes.

If Claude Code already runs Mizan's full `ops/session-hook.mjs` setup, `connect` leaves it alone, so work is never counted twice.

## Read it

| Command | What you get |
| :--- | :--- |
| `mizan log work` | What needs a look, then the work grouped by project |
| `mizan log work --project NAME` | One project only |
| `mizan log work --all` | Also empty sessions and trials in the temporary folder |
| `mizan log work --json` | One JSON object per session, newest first, also empty and trial sessions. Takes `--project` and `--limit` |
| `mizan log verify` | Whether any sealed line was changed |
| `mizan log show` | The raw lines |

## Where each line came from

| Source | Meaning |
| :--- | :--- |
| `hook` | Mizan saw the event when it happened. |
| `log` | The hook was silent, so Mizan read the agent's own log on this machine. |
| `report` | The model said so through `mizan_report`. It is shown as a claim and never counted as proof. |

If a model says a check passed and no check was seen, `mizan log work` says so.

## What is stored

Stored: your request (shortened), file paths, commands, exit results, approval questions, times, and the project name.

Not stored: the model's thinking, its replies, or file contents. Common key, token and password formats are replaced before a line is written. That filter works on known patterns, so do not treat it as a guarantee.

Everything stays in `ops/` inside Mizan's data folder: `~/.claude/brain` if you run from source, `~/.mizan` for an npm install.

## Use it on a second machine

```bash
mizan log folder "/path/to/a/synced/folder"
mizan log key --copy
# on the other machine, then paste the key
mizan log join "/path/to/a/synced/folder"
```

Segments are encrypted with AES-256-GCM and signed by the machine that wrote them. Each machine writes only its own subfolder. Anyone with the pairing key can read the log, so share it like a password.

## Limits

- A line is protected from the moment Mizan seals it. A change made before that is not detectable.
- Someone who controls the machine can rebuild its chain. A copy on a second machine exposes that.
- The Codex app often edits files through shell commands. Those commands are recorded, but the file list can be incomplete.
- Antigravity has no approval event, so approvals stay empty.
- With `npx` there is no live hook, because npm may clear that folder. Codex and Antigravity are read from their own logs instead, and Claude Code is not recorded.
- Cursor and OpenCode are not logged yet.
