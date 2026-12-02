#!/usr/bin/env bash
# Mizan Zero-AI Bootstrapper for macOS & Linux
# Usage:
#   bash bootstrap.sh --dry-run
#   bash bootstrap.sh --install-agents
#   bash bootstrap.sh --install-agents --skip-cron
set -euo pipefail

BRAIN_ROOT="$(cd "$(dirname "$0")" && pwd)"
DRY_RUN=0
INSTALL_AGENTS=0
SKIP_CRON=0

while (($#)); do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --install-agents) INSTALL_AGENTS=1 ;;
    --skip-cron) SKIP_CRON=1 ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) echo "Unknown flag: $1" >&2; exit 2 ;;
  esac
  shift
done

step() { printf "\n=== %s ===\n" "$1"; }

ensure_pkg() {
  local cmd="$1" brew_pkg="$2" apt_pkg="$3"
  if command -v "$cmd" >/dev/null 2>&1; then
    printf "  [OK]      %-10s (%s)\n" "$cmd" "$(command -v "$cmd")"
    return
  fi
  if ((DRY_RUN)); then
    printf "  [DRY-RUN] Would install %s (brew: %s | apt: %s)\n" "$cmd" "$brew_pkg" "$apt_pkg"
    return
  fi
  if command -v brew >/dev/null 2>&1; then
    echo "  [INSTALL] brew install $brew_pkg"
    brew install "$brew_pkg"
  elif command -v apt-get >/dev/null 2>&1; then
    echo "  [INSTALL] sudo apt-get install -y $apt_pkg"
    sudo apt-get update -qq && sudo apt-get install -y "$apt_pkg"
  else
    echo "  [MISSING] $cmd - install manually (no brew/apt detected)"
  fi
}

ensure_npm_agent() {
  local cmd="$1" pkg="$2"
  if command -v "$cmd" >/dev/null 2>&1; then
    printf "  [OK]      %-10s (%s)\n" "$cmd" "$(command -v "$cmd")"
    return
  fi
  if ((DRY_RUN)); then
    printf "  [DRY-RUN] Would run: npm install -g %s\n" "$pkg"
    return
  fi
  echo "  [INSTALL] npm install -g $pkg"
  npm install -g "$pkg"
}

echo "Mizan Zero-AI Bootstrapper (macOS / Linux) | Root: $BRAIN_ROOT"
((DRY_RUN)) && echo "MODE: DRY-RUN (no changes will be made)"

step "Stage 1: Minimum Prerequisites (git, node, python3, gh, ripgrep)"
ensure_pkg git     git     git
ensure_pkg node    node    nodejs
ensure_pkg python3 python  python3
ensure_pkg gh      gh      gh
ensure_pkg rg      ripgrep ripgrep

step "Stage 2: Optional CLI Agents (OpenCode Free Tier, Claude Code, Codex)"
if ((INSTALL_AGENTS)); then
  ensure_npm_agent opencode "opencode-ai"
  ensure_npm_agent claude   "@anthropic-ai/claude-code"
  ensure_npm_agent codex    "@openai/codex"
else
  echo "  Skipped (pass --install-agents to auto-install opencode, claude, codex via npm)."
fi

step "Stage 3: Sync Mizan Configs across 5 Agents (05-APPLY-BRAIN.sh)"
if ((DRY_RUN)); then
  echo "  [DRY-RUN] Would run: bash $BRAIN_ROOT/05-APPLY-BRAIN.sh --apply --agents --yes"
else
  bash "$BRAIN_ROOT/05-APPLY-BRAIN.sh" --apply --agents --yes
fi

step "Stage 4: Weekly 0-Token Kaizen Audit (Cron: Sundays 09:00)"
CRON_LINE="0 9 * * 0 $(command -v python3 || echo python3) \"$BRAIN_ROOT/scripts/weekly-health.py\" >/dev/null 2>&1 # mizan-weekly-audit"
if ((SKIP_CRON)); then
  echo "  Skipped (--skip-cron)."
elif ((DRY_RUN)); then
  echo "  [DRY-RUN] Would ensure crontab entry: $CRON_LINE"
elif command -v crontab >/dev/null 2>&1; then
  (crontab -l 2>/dev/null | grep -v "mizan-weekly-audit"; echo "$CRON_LINE") | crontab -
  echo "  [OK] Weekly crontab entry registered (Sundays 09:00)."
else
  echo "  [WARN] crontab not found; run scripts/weekly-health.py manually or via systemd timer."
fi

step "Stage 5: Diagnostics (brain-doctor.py + weekly-health.py)"
if ((DRY_RUN)); then
  echo "  [DRY-RUN] Would run python3 06-VENTURE-OS/brain-doctor.py and scripts/weekly-health.py"
elif command -v python3 >/dev/null 2>&1; then
  python3 "$BRAIN_ROOT/06-VENTURE-OS/brain-doctor.py" || true
  python3 "$BRAIN_ROOT/scripts/weekly-health.py" || true
fi

step "Next Steps"
echo "  1. Start Action Center:  node \"$BRAIN_ROOT/action-center/server.mjs\""
echo "     Open in browser:      http://127.0.0.1:4321"
echo "  2. Connect 4-tool MCP:   claude mcp add brain-hub -- node \"$BRAIN_ROOT/hub-mcp/index.mjs\""
