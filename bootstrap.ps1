<#
.SYNOPSIS
  Brain v2 Zero-AI Bootstrapper for a fresh Windows 11 machine (PowerShell 5.1-safe).

.DESCRIPTION
  Stage 1: Checks and installs minimum required tools via winget (Git, Node.js LTS, Python 3, gh, ripgrep).
  Stage 2: Optionally installs CLI agents (-InstallAgents: opencode-ai, claude-code, codex).
  Stage 3: Syncs Brain v2 across all 5 agent paths, registers the weekly Windows Scheduled Task,
           runs brain-doctor.py + weekly-health.py, and optionally hands off to a CLI agent.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\bootstrap.ps1 -DryRun
  powershell -ExecutionPolicy Bypass -File .\bootstrap.ps1 -InstallAgents
  powershell -ExecutionPolicy Bypass -File .\bootstrap.ps1 -InstallAgents -LaunchAgent opencode
#>
param(
  [switch]$DryRun,
  [switch]$InstallAgents,
  [switch]$SkipScheduler,
  [ValidateSet("none", "opencode", "claude", "codex")]
  [string]$LaunchAgent = "none"
)

$ErrorActionPreference = "Stop"
$BrainRoot = Split-Path -Parent $MyInvocation.MyCommand.Path

function Write-Step([string]$Msg) {
  Write-Host "`n=== $Msg ===" -ForegroundColor Cyan
}

function Find-Winget {
  $cmd = Get-Command winget -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $fallback = Join-Path $env:LOCALAPPDATA "Microsoft\WindowsApps\winget.exe"
  if (Test-Path $fallback) { return $fallback }
  return $null
}

function Ensure-WingetPackage([string]$CmdName, [string]$WingetId, [string]$WingetExe) {
  $found = Get-Command $CmdName -ErrorAction SilentlyContinue
  if ($found) {
    Write-Host "  [OK]      $CmdName ($($found.Source))" -ForegroundColor Green
    return
  }
  if (-not $WingetExe) {
    Write-Host "  [MISSING] $CmdName - winget not found; install $WingetId manually." -ForegroundColor Yellow
    return
  }
  if ($DryRun) {
    Write-Host "  [DRY-RUN] Would install $WingetId via winget" -ForegroundColor Yellow
    return
  }
  Write-Host "  [INSTALL] Installing $WingetId via winget..." -ForegroundColor Yellow
  & $WingetExe install --id $WingetId --exact --accept-package-agreements --accept-source-agreements
}

function Ensure-NpmAgent([string]$CmdName, [string]$PkgName) {
  $found = Get-Command $CmdName -ErrorAction SilentlyContinue
  if ($found) {
    Write-Host "  [OK]      $CmdName ($($found.Source))" -ForegroundColor Green
    return
  }
  if ($DryRun) {
    Write-Host "  [DRY-RUN] Would run: npm install -g $PkgName" -ForegroundColor Yellow
    return
  }
  Write-Host "  [INSTALL] npm install -g $PkgName ..." -ForegroundColor Yellow
  npm install -g $PkgName
}

Write-Host "Brain v2 Zero-AI Bootstrapper | Root: $BrainRoot" -ForegroundColor White
if ($DryRun) { Write-Host "MODE: DRY-RUN (no changes will be made)" -ForegroundColor Yellow }

# Stage 1: Minimum Prerequisites (Zero AI)
Write-Step "Stage 1: Minimum Prerequisites (Git, Node.js, Python, gh, ripgrep)"
$winget = Find-Winget
Ensure-WingetPackage "git"    "Git.Git"                    $winget
Ensure-WingetPackage "node"   "OpenJS.NodeJS.LTS"          $winget
Ensure-WingetPackage "python" "Python.Python.3.13"         $winget
Ensure-WingetPackage "gh"     "GitHub.cli"                 $winget
Ensure-WingetPackage "rg"     "BurntSushi.ripgrep.MSVC"    $winget

# Stage 2: Optional CLI Agents
Write-Step "Stage 2: CLI Agents (OpenCode Free Tier, Claude Code, Codex)"
if ($InstallAgents) {
  Ensure-NpmAgent "opencode" "opencode-ai"
  Ensure-NpmAgent "claude"   "@anthropic-ai/claude-code"
  Ensure-NpmAgent "codex"    "@openai/codex"
} else {
  Write-Host "  Skipped (pass -InstallAgents to auto-install opencode, claude, codex via npm)." -ForegroundColor DarkGray
}

# Stage 3: Sync Brain v2 across all 5 agents
Write-Step "Stage 3: Sync Brain v2 Configs (05-APPLY-BRAIN.sh)"
$gitBash = "C:\Program Files\Git\bin\bash.exe"
if (-not (Test-Path $gitBash)) {
  $bashCmd = Get-Command bash -ErrorAction SilentlyContinue
  if ($bashCmd) { $gitBash = $bashCmd.Source }
}
if ($gitBash -and (Test-Path $gitBash)) {
  $posixRoot = ($BrainRoot -replace "\\", "/") -replace "^([A-Za-z]):", '/$1'
  $posixRoot = $posixRoot.Substring(0, 2).ToLower() + $posixRoot.Substring(2)
  if ($DryRun) {
    Write-Host "  [DRY-RUN] Would run: bash $posixRoot/05-APPLY-BRAIN.sh --apply --agents --yes" -ForegroundColor Yellow
  } else {
    & $gitBash -c "cd '$posixRoot' && bash 05-APPLY-BRAIN.sh --apply --agents --yes"
  }
} else {
  Write-Host "  [WARN] Git Bash not found yet. Re-open terminal after Git install and re-run bootstrap.ps1." -ForegroundColor Yellow
}

# Stage 4: Register Weekly Health Audit in Windows Task Scheduler
Write-Step "Stage 4: Weekly Scheduled Health Audit (Sundays 09:00)"
if (-not $SkipScheduler) {
  $pyCmd = Get-Command python -ErrorAction SilentlyContinue
  $weeklyScript = Join-Path $BrainRoot "scripts\weekly-health.py"
  if ($pyCmd -and (Test-Path $weeklyScript)) {
    $tr = "`"$($pyCmd.Source)`" `"$weeklyScript`""
    if ($DryRun) {
      Write-Host "  [DRY-RUN] Would register Task 'BrainV2-WeeklyHealthAudit': $tr" -ForegroundColor Yellow
    } else {
      schtasks /Create /TN "BrainV2-WeeklyHealthAudit" /SC WEEKLY /D SUN /ST 09:00 /TR $tr /F | Out-Null
      Write-Host "  [OK] Scheduled Task 'BrainV2-WeeklyHealthAudit' registered." -ForegroundColor Green
    }
  } else {
    Write-Host "  [WARN] Python or weekly-health.py not found; skipping scheduler." -ForegroundColor Yellow
  }
} else {
  Write-Host "  Skipped (-SkipScheduler)." -ForegroundColor DarkGray
}

# Stage 5: Doctor + Initial Health Snapshot
Write-Step "Stage 5: Diagnostics (brain-doctor.py + weekly-health.py)"
$doctorScript = Join-Path $BrainRoot "06-VENTURE-OS\brain-doctor.py"
$weeklyScript2 = Join-Path $BrainRoot "scripts\weekly-health.py"
if (-not $DryRun -and (Get-Command python -ErrorAction SilentlyContinue)) {
  if (Test-Path $doctorScript) { python $doctorScript }
  if (Test-Path $weeklyScript2) { python $weeklyScript2 }
} else {
  Write-Host "  [DRY-RUN] Would run brain-doctor.py and weekly-health.py" -ForegroundColor Yellow
}

Write-Step "Next Steps"
Write-Host "  1. Start Action Center:  node `"$BrainRoot\action-center\server.mjs`"" -ForegroundColor Green
Write-Host "     Open in browser:      http://127.0.0.1:4321" -ForegroundColor Green
Write-Host "  2. Authenticate CLIs:    gh auth login ; opencode auth login" -ForegroundColor White

if ($LaunchAgent -ne "none") {
  $handoffPrompt = "Read ~/.claude/brain/06-VENTURE-OS/brain-doctor.py output and ~/.claude/brain/07-WEEKLY-OS-HEALTH.md, verify all tools/auth on this new machine, and guide me through any missing logins or optional installs."
  if ($DryRun) {
    Write-Host "  [DRY-RUN] Would launch agent '$LaunchAgent' with handoff prompt." -ForegroundColor Yellow
  } else {
    Write-Host "`nHanding off remaining machine setup to $LaunchAgent..." -ForegroundColor Cyan
    & $LaunchAgent $handoffPrompt
  }
}
