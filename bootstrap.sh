#!/usr/bin/env bash
# Mizan Minimal Zero-Dependency Bootstrapper (macOS & Linux)
# Verifies Node 24+, Git, runs isolated selftests, and optionally auto-connects agents.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DO_CONNECT=0
DO_FEED=0

for arg in "$@"; do
  case "$arg" in
    --connect) DO_CONNECT=1 ;;
    --sync-feed) DO_FEED=1 ;;
    -h|--help)
      echo "Usage: ./bootstrap.sh [--connect] [--sync-feed]"
      echo "  --connect    Auto-wire hub-mcp into Claude Code, OpenCode, Codex, and Cursor"
      echo "  --sync-feed  Sync verified Ed25519 starter lessons from feed/lessons/"
      exit 0
      ;;
  esac
done

echo "==> Mizan Bootstrap (macOS / Linux) | Root: $ROOT"

if ! command -v git >/dev/null 2>&1; then
  echo "ERROR: git is required. Install via Homebrew (brew install git) or your package manager."
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js 24+ is required (zero-dep node:sqlite + Ed25519)."
  echo "       macOS: brew install node@24   |   Linux: nvm install 24"
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "ERROR: Found Node.js v$(node -v). Mizan requires Node.js 24+."
  exit 1
fi
echo "OK: Node $(node -v) + $(git --version)"

echo "==> Running isolated selftests..."
node "$ROOT/hub-mcp/selftest.mjs"
node "$ROOT/ops/distill-selftest.mjs"

if [ "$DO_CONNECT" -eq 1 ]; then
  echo "==> Auto-connecting hub-mcp across installed coding agents..."
  node "$ROOT/hub-mcp/connect.mjs" --agents claude,opencode,codex,cursor
else
  echo "==> Previewing hub-mcp agent auto-connect (pass --connect to apply):"
  node "$ROOT/hub-mcp/connect.mjs" --dry-run
fi

if [ "$DO_FEED" -eq 1 ] && [ -d "$ROOT/feed/lessons" ]; then
  echo "==> Syncing verified Ed25519 community lessons..."
  node "$ROOT/ops/feed-sync.mjs" --source "$ROOT/feed/lessons"
fi

echo ""
echo "Mizan is ready! Start the hardened Action Center with:"
echo "  node \"$ROOT/action-center/server.mjs\""
