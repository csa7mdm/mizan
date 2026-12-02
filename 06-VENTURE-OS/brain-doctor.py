#!/usr/bin/env python3
"""Brain v2 Environment Doctor (0 LLM tokens, Windows 11 native, read-only).

Checks required and optional tools for the 5-agent fleet and Venture OS without
triggering downloads (never invokes npx). Exits 1 only if core tools (node/git/python) are missing.
"""
import os
import pathlib
import shutil
import socket
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def run_ver(cmd: list[str], timeout: int = 8) -> tuple[bool, str]:
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        out = (proc.stdout or proc.stderr or "").strip().splitlines()
        first = out[0].strip() if out else f"exit={proc.returncode}"
        return proc.returncode == 0, first
    except Exception as e:
        return False, str(e)


def check_port(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=1.0):
            return True
    except OSError:
        return False


def main() -> int:
    print("== Brain v2 Doctor (Windows 11 Fleet & Tool Audit) ==")
    core_missing = 0

    core_tools = [
        ("node", ["node", "--version"], "winget install OpenJS.NodeJS.LTS"),
        ("git", ["git", "--version"], "winget install Git.Git"),
        ("python", ["python", "--version"], "scoop install python"),
    ]
    optional_tools = [
        ("pnpm", ["pnpm", "--version"], "corepack enable; corepack prepare pnpm@latest --activate"),
        ("gh", ["gh", "--version"], "winget install GitHub.cli"),
        ("rg (ripgrep)", ["rg", "--version"], "winget install BurntSushi.ripgrep.MSVC"),
        ("opencode", ["opencode", "--version"], "npm install -g opencode-ai"),
        ("claude", ["claude", "--version"], "npm install -g @anthropic-ai/claude-code"),
        ("codex", ["codex", "--version"], "npm install -g @openai/codex"),
        ("ollama", ["ollama", "--version"], "winget install Ollama.Ollama"),
        ("k6 (load)", ["k6", "version"], "winget install Grafana.k6"),
    ]

    print("\n[Core Tools]")
    for name, cmd, install_hint in core_tools:
        exe = shutil.which(cmd[0])
        if exe:
            ok, ver = run_ver([exe] + cmd[1:])
            print(f"  OK       {name:14s} {ver}")
        else:
            core_missing += 1
            print(f"  MISSING  {name:14s} Install: {install_hint}")

    print("\n[Fleet & Optional Tools]")
    for name, cmd, install_hint in optional_tools:
        exe = shutil.which(cmd[0])
        if exe:
            ok, ver = run_ver([exe] + cmd[1:])
            status = "OK" if ok else "WARN"
            print(f"  {status:8s} {name:14s} {ver}")
        else:
            print(f"  OPTIONAL {name:14s} Not on PATH. Suggest: {install_hint}")

    winget_path = pathlib.Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WindowsApps" / "winget.exe"
    print(f"  {'OK' if winget_path.exists() else 'OPTIONAL':8s} {'winget':14s} {winget_path if winget_path.exists() else 'not found'}")

    print("\n[5-Agent Entry Files & Action Center]")
    home = pathlib.Path.home()
    entries = [
        ("Claude Code", home / ".claude" / "CLAUDE.md"),
        ("Antigravity", home / ".gemini" / "GEMINI.md"),
        ("Codex", home / ".codex" / "AGENTS.md"),
        ("OpenCode", home / ".config" / "opencode" / "AGENTS.md"),
        ("Cursor", home / ".cursor" / "rules" / "brain-core.mdc"),
    ]
    for label, p in entries:
        if p.exists():
            print(f"  SYNCED   {label:14s} {p} ({p.stat().st_size} bytes)")
        else:
            print(f"  MISSING  {label:14s} {p} (run 05-APPLY-BRAIN.sh --apply --agents)")

    ac_up = check_port("127.0.0.1", 4321)
    print(f"  {'RUNNING' if ac_up else 'STOPPED':8s} {'Action Center':14s} http://127.0.0.1:4321")

    print()
    if core_missing:
        print(f"Doctor finished: {core_missing} core tool(s) missing.")
        return 1
    print("Doctor finished: All core tools healthy.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
