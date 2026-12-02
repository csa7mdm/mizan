#!/usr/bin/env bash
# Read-only check that Brain v2 is installed across all 5 agents. Exit code = number of failed checks.
#   bash ~/.claude/brain/07-VERIFY.sh
B="$(cd "$(dirname "$0")" && pwd)"
C="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
S="$B/03-PERSONALIZED-SKILLS"
fail=0
ok()  { echo "  ok    $1"; }
bad() { echo "  FAIL  $1"; fail=$((fail + 1)); }
chk() { if eval "$2" >/dev/null 2>&1; then ok "$1"; else bad "$1"; fi; }
same_dir() { diff -rq --strip-trailing-cr "$1" "$2"; }
same_file() { diff -q --strip-trailing-cr "$1" "$2"; }

echo "== Brain repo"
chk "secret-scan hook enabled" '[ "$(git -C "$B" config core.hooksPath)" = hooks ]'
chk "lesson script self-test" 'python "$S/learn/scripts/lesson.py" selftest'
chk "MODEL-REGISTRY.json valid JSON" 'python -m json.tool < "$B/MODEL-REGISTRY.json"'
chk "ops/FLEET-STATUS.json valid JSON" 'python -m json.tool < "$B/ops/FLEET-STATUS.json"'

echo "== Claude Code ($C)"
chk "CLAUDE.md matches the brain" 'same_file "$B/01-CACHE-OPTIMIZED-CLAUDE.md" "$C/CLAUDE.md"'
chk "CLAUDE.md imports lessons and projects" '[ "$(grep -c "^@~/.claude/brain/" "$C/CLAUDE.md")" = 2 ]'
chk "LESSONS.md exists and has <=30 lessons" 'n=$(grep -c "^- \[" "$B/LESSONS.md"); [ "$n" -ge 1 ] && [ "$n" -le 30 ]'
if [ -d "$S" ]; then
  for d in "$S"/*/; do n=$(basename "$d"); chk "skill $n installed and current" 'same_dir "$d" "$C/skills/$n"'; done
fi
if [ -d "$B/04-STACK-RULES/global" ]; then
  for r in "$B"/04-STACK-RULES/global/*.md; do chk "rule $(basename "$r")" 'same_file "$r" "$C/rules/$(basename "$r")"'; done
fi

core_tail="$(cat "$B/AGENTS-CORE.md" "$B/LESSONS.md" | tr -d '\r')"
for triple in "Codex:codex:$HOME/.codex/AGENTS.md" "Antigravity:antigravity:$HOME/.gemini/GEMINI.md" "OpenCode:opencode:$HOME/.config/opencode/AGENTS.md"; do
  IFS=: read -r name aid f <<<"$triple"
  echo "== $name"
  chk "$(basename "$f") has $aid fleet identity header" 'grep -q "<!-- brain-v2:identity:$aid -->" "$f"'
  chk "$(basename "$f") contains current core rules + lessons" 'grep -q "Pre-Flight Kickoff Gate" "$f" && grep -q "ai-os:lessons:end" "$f"'
done

echo "== Cursor (Entry Plan)"
CUR_FILE="$HOME/.cursor/rules/brain-core.mdc"
chk "brain-core.mdc exists" '[ -s "$CUR_FILE" ]'
chk "brain-core.mdc is ultra-thin (<=30 lines)" '[ "$(wc -l < "$CUR_FILE")" -le 30 ]'

echo "== Portable skills & prefix hygiene"
for dir in "$HOME/.codex/skills" "$HOME/.agents/skills"; do
  for n in checkpoint quiet-run dotnet learn; do chk "$n in ${dir#$HOME/}" 'same_dir "$S/$n" "$dir/$n"'; done
  cnt=$(find "$dir" -maxdepth 1 -mindepth 1 -type d 2>/dev/null | wc -l)
  chk "${dir#$HOME/} slimmed (<=20 skills, actual=$cnt)" '[ "$cnt" -le 20 ]'
done

echo
if [ $fail -eq 0 ]; then echo "ALL CHECKS PASSED"; else echo "$fail CHECK(S) FAILED - re-run 05-APPLY-BRAIN.sh --apply --agents"; fi
exit $fail
