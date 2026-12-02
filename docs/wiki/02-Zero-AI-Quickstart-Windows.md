# 02 — Zero-AI Quickstart (Fresh Windows 11 Machine)

Mizan can bootstrap a brand-new Windows 11 machine **before any AI agent is installed**, using the PowerShell 5.1-safe `bootstrap.ps1` script.

## One-Command Bootstrap

```powershell
git clone https://github.com/csa7mdm/mizan.git "$env:USERPROFILE\.claude\brain"
cd "$env:USERPROFILE\.claude\brain"

# Preview everything without changing the system
powershell -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun -InstallAgents

# Execute full setup (installs core tools + optional CLI agents + syncs fleet + schedules weekly audit)
powershell -ExecutionPolicy Bypass -File .\bootstrap.ps1 -InstallAgents

# Optional: hand off remaining logins/setup to OpenCode Free Tier automatically
powershell -ExecutionPolicy Bypass -File .\bootstrap.ps1 -InstallAgents -LaunchAgent opencode
```

## What `bootstrap.ps1` Does Automatically
1. **Stage 1 (Minimum Prerequisites via `winget`):** Checks and installs `Git`, `Node.js LTS (v24+)`, `Python 3`, `GitHub CLI (gh)`, and `ripgrep (rg)` if missing.
2. **Stage 2 (Optional CLI Agents):** With `-InstallAgents`, installs `opencode-ai` (`$0` Free Tier), `@anthropic-ai/claude-code`, and `@openai/codex`.
3. **Stage 3 (5-Agent Fleet Sync):** Runs `05-APPLY-BRAIN.sh --apply --agents --yes` via Git Bash (copies files safely; no Windows symlink admin issues).
4. **Stage 4 (Weekly Kaizen Scheduler):** Registers `BrainV2-WeeklyHealthAudit` in Windows Task Scheduler (Sundays 09:00).
5. **Stage 5 (Diagnostics):** Runs `06-VENTURE-OS/brain-doctor.py` and `scripts/weekly-health.py` at `0` LLM tokens.

## Verify Installation Anytime
```powershell
python .\06-VENTURE-OS\brain-doctor.py
& "C:\Program Files\Git\bin\bash.exe" -c 'cd "$HOME/.claude/brain" && bash 07-VERIFY.sh'
```
