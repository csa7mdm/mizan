#!/usr/bin/env bash
# Propagate brain/ into all 5 agent config dirs (Claude Code, Antigravity, Codex, OpenCode, Cursor).
# Dry-run unless --apply. Everything replaced is moved to a backup folder.
#
#   05-APPLY-BRAIN.sh                         show what would happen for every ~/.claude* profile that has sessions
#   05-APPLY-BRAIN.sh --apply                 do it, asking before each step (add --yes to skip prompts)
#   05-APPLY-BRAIN.sh --target DIR            only this config dir (repeatable)
#   05-APPLY-BRAIN.sh --repo DIR --stack unity|dotnet   install a per-repo stack rule into DIR/.claude/rules
#   05-APPLY-BRAIN.sh --agents                also sync Antigravity, Codex, OpenCode, Cursor + portable skills
#
# ponytail: copies, not symlinks. Windows symlinks need Developer Mode or admin; re-run this script after editing brain/.
set -euo pipefail
BRAIN="$(cd "$(dirname "$0")" && pwd)"
APPLY=0; AGENTS=0; YES=0; TARGETS=(); REPO=""; STACK=""
SUPERSEDED="docker-expert github-actions-templates enhance-prompt csharp-pro dotnet-architect dotnet-backend dotnet-backend-patterns mcp-builder"
PORTABLE="checkpoint quiet-run dotnet learn"

while (($#)); do
  case "$1" in
    --apply) APPLY=1 ;;
    --agents) AGENTS=1 ;;
    --yes|-y) YES=1 ;;
    --target) TARGETS+=("${2:?--target needs a dir}"); shift ;;
    --repo) REPO="${2:?--repo needs a dir}"; shift ;;
    --stack) STACK="${2:?--stack needs unity|dotnet}"; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

if ((${#TARGETS[@]} == 0)) && [[ -z $REPO ]]; then
  for d in "$HOME"/.claude*/; do
    if [[ -d "${d}projects" ]]; then TARGETS+=("${d%/}"); fi
  done
fi
STAMP=$(date +%Y%m%d-%H%M%S)
((APPLY)) && echo "APPLY mode" || echo "DRY RUN (nothing is changed; add --apply to execute)"

run() { if ((APPLY)); then "$@"; else echo "  would: $*"; fi; }
ask() { ((APPLY)) || return 0; ((YES)) && return 0; local a; read -r -p "$1 [y/N] " a; [[ $a == [yY]* ]]; }
put() { # put SRC DST BACKUPDIR : back up DST if present, then copy SRC to DST
  if [[ -e $2 ]]; then run mkdir -p "$3"; run mv "$2" "$3/"; fi
  run mkdir -p "$(dirname "$2")"
  run cp -r "$1" "$2"
}

fleet_header() {
  local agent="$1"
  case "$agent" in
    antigravity)
      cat <<'EOF'
<!-- brain-v2:identity:antigravity -->
> **Fleet Identity:** You are **Antigravity (`agy`)** — Lead Coordinator, Browser QA, MCP Ops, and Workflow Runner.
> **Peer Agents (4):** Claude Code (deep multi-file/`--worktree`), Codex (independent review/tests), OpenCode Free Tier (`$0` boilerplate, verify-gated), Cursor Entry Plan (tight quota: surgical IDE edits only).
> **Live Ops State:** `~/.claude/brain/ops/FLEET-STATUS.json` | `~/.claude/brain/MODEL-REGISTRY.json` | `~/.claude/brain/active-projects.md` | `~/.claude/brain/ops/DECISIONS.md`

EOF
      ;;
    codex)
      cat <<'EOF'
<!-- brain-v2:identity:codex -->
> **Fleet Identity:** You are **Codex CLI / App** — Independent Second-Opinion Reviewer, Diff Auditor, and Edge-Case Unit Test Generator.
> **Peer Agents (4):** Antigravity (Lead/Browser/MCP), Claude Code (deep multi-file/`--worktree`), OpenCode Free Tier (`$0` boilerplate, verify-gated), Cursor Entry Plan (tight quota: surgical IDE edits only).
> **Live Ops State:** `~/.claude/brain/ops/FLEET-STATUS.json` | `~/.claude/brain/MODEL-REGISTRY.json` | `~/.claude/brain/active-projects.md` | `~/.claude/brain/ops/DECISIONS.md`

EOF
      ;;
    opencode)
      cat <<'EOF'
<!-- brain-v2:identity:opencode -->
> **Fleet Identity:** You are **OpenCode (Free Tier)** — `$0` Offload Worker for boilerplate, templates, mocks, docs, and mechanical refactors. Every output MUST pass deterministic local checks (`typecheck`/`lint`/`tests`) before merge. Never own security/RLS architecture solo.
> **Peer Agents (4):** Antigravity (Lead/Browser/MCP), Claude Code (deep multi-file/`--worktree`), Codex (independent review/tests), Cursor Entry Plan (tight quota: surgical IDE edits only).
> **Live Ops State:** `~/.claude/brain/ops/FLEET-STATUS.json` | `~/.claude/brain/MODEL-REGISTRY.json` | `~/.claude/brain/active-projects.md` | `~/.claude/brain/ops/DECISIONS.md`

EOF
      ;;
  esac
}

cursor_thin_rule() {
  cat <<'EOF'
---
description: Brain v2 core invariants for Cursor (Entry Plan - tight quota conservation)
alwaysApply: true
---
# Brain v2 Core (Cursor Entry Plan)
- **Quota Rule:** Cursor is on the Entry Plan (`yellow-conserve`). Reserve for surgical IDE edits only; offload boilerplate to OpenCode Free Tier and deep multi-file work to Claude Code or Antigravity.
- **Single Source of Truth:** Read `~/.claude/brain/AGENTS-CORE.md`, `~/.claude/brain/LESSONS.md`, and `~/.claude/brain/ops/DECISIONS.md` on demand. Check `~/.claude/brain/ops/FLEET-STATUS.json` before major work.
- **Token & Cache Discipline:** Never switch models mid-session. At 120k-150k context or low quota, write `HANDOFF.md` (<=40 lines) + starter prompt for the next agent in `fallbackChain`.
- **Anti-Hallucination & Cleanup:** Log blocking ambiguities in `~/.claude/brain/ops/DECISION-QUEUE.json` (2-3 options + 1 recommendation). Temporary files live only in `_scratch/`; move suspected unused files to `_archive/` instead of deleting.
- **Language:** If the Founder writes `عربي`, reply in Arabic from then on. Verify before claiming done.
EOF
}

for T in ${TARGETS[@]+"${TARGETS[@]}"}; do
  if [[ ! -d $T ]]; then echo "skip (not a directory): $T"; continue; fi
  echo "== profile: $T"
  BAK="$T/brain-backup-$STAMP"
  if ask "Install global CLAUDE.md?"; then
    put "$BRAIN/01-CACHE-OPTIMIZED-CLAUDE.md" "$T/CLAUDE.md" "$BAK"
  fi
  if ask "Install skills (same-named ones are backed up, superseded ones are moved to the backup)?"; then
    for s in "$BRAIN"/03-PERSONALIZED-SKILLS/*/; do
      put "${s%/}" "$T/skills/$(basename "$s")" "$BAK/skills"
    done
    for n in $SUPERSEDED; do
      if [[ -d "$T/skills/$n" ]]; then run mkdir -p "$BAK/skills"; run mv "$T/skills/$n" "$BAK/skills/"; fi
    done
  fi
  if ask "Install global path-scoped rules (python, web, powershell)?"; then
    for r in "$BRAIN"/04-STACK-RULES/global/*.md; do
      put "$r" "$T/rules/$(basename "$r")" "$BAK/rules"
    done
  fi
done

if [[ -n $REPO ]]; then
  RULE="$BRAIN/04-STACK-RULES/per-repo/$STACK.md"
  if [[ ! -d $REPO || ! -f $RULE ]]; then echo "--repo needs an existing dir and --stack unity|dotnet" >&2; exit 2; fi
  echo "== repo: $REPO ($STACK)"
  if ask "Install $STACK rule into $REPO/.claude/rules?"; then
    put "$RULE" "$REPO/.claude/rules/$STACK.md" "$REPO/.claude/brain-backup-$STAMP"
  fi
fi

if ((AGENTS)); then
  for A in "$HOME/.codex/skills" "$HOME/.agents/skills"; do
    if [[ ! -d $A ]]; then continue; fi
    echo "== agent skills: $A ($(find "$A" -maxdepth 1 -mindepth 1 -type d | wc -l) skills already there)"
    if ask "Copy portable skills ($PORTABLE)?"; then
      for n in $PORTABLE; do put "$BRAIN/03-PERSONALIZED-SKILLS/$n" "$A/$n" "$A/../brain-backup-$STAMP"; done
    fi
  done

  # Global instruction files for Antigravity, Codex, and OpenCode: Fleet Identity + core rules + lessons.
  for triple in "codex:$HOME/.codex:AGENTS.md" "antigravity:$HOME/.gemini:GEMINI.md" "opencode:$HOME/.config/opencode:AGENTS.md"; do
    IFS=: read -r aid d f <<<"$triple"
    if [[ ! -d $d ]]; then run mkdir -p "$d"; fi
    if ask "Write $d/$f ($aid identity + core rules + lessons)?"; then
      if [[ -s "$d/$f" ]]; then run cp "$d/$f" "$d/$f.bak-$STAMP"; fi
      if ((APPLY)); then
        { fleet_header "$aid"; cat "$BRAIN/AGENTS-CORE.md" "$BRAIN/LESSONS.md"; } >"$d/$f"
      else
        echo "  would: write $d/$f ($aid identity + AGENTS-CORE.md + LESSONS.md)"
      fi
    fi
  done

  # Target #5: Cursor (Entry Plan) — ultra-thin always-apply rule (<= 30 lines)
  CUR_DIR="$HOME/.cursor/rules"
  CUR_FILE="$CUR_DIR/brain-core.mdc"
  if ask "Write $CUR_FILE (Cursor Entry Plan thin rule)?"; then
    run mkdir -p "$CUR_DIR"
    if [[ -s "$CUR_FILE" ]]; then run cp "$CUR_FILE" "$CUR_FILE.bak-$STAMP"; fi
    if ((APPLY)); then
      cursor_thin_rule >"$CUR_FILE"
    else
      echo "  would: write $CUR_FILE (<=30 lines thin rule)"
    fi
  fi
fi
echo "done. Restart active agent sessions to pick up changes."
