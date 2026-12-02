#!/usr/bin/env python3
r"""Brain v2 Weekly OS Health Audit (0 LLM tokens, Windows 11 native).

Generates:
  - ~\.claude\brain\07-WEEKLY-OS-HEALTH.md
  - ~\.claude\brain\ops\health-snapshot.json

Checks:
  1. 5-Agent Fixed Prefix Budget (RED alert > 15,000 est. tokens)
  2. Skill ROI (actual Skill invocations in last 30d transcripts vs. active skill size)
  3. Dynamic Model Registry verification via `opencode models` (auto-fallback if primary free model deprecated)
  4. Lessons Learned health (<= 30 cap, pending queue)
  5. Cross-Project Portfolio Pulse (git cleanliness + HANDOFF.md age)
"""
import collections
import datetime
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import time

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
BRAIN_ROOT = SCRIPT_DIR.parent
OPS_DIR = BRAIN_ROOT / "ops"
HOME = pathlib.Path.home()


def read_json(p: pathlib.Path, default):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return default


def run_cmd(cmd: list[str], cwd: pathlib.Path | None = None, timeout: int = 10) -> tuple[bool, str]:
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(cwd) if cwd else None,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return proc.returncode == 0, (proc.stdout or proc.stderr or "").strip()
    except Exception as e:
        return False, str(e)


def audit_fleet_prefix() -> tuple[list[dict], int]:
    fleet = read_json(OPS_DIR / "FLEET-STATUS.json", {"prefixTargetTokens": 15000, "agents": []})
    target = int(fleet.get("prefixTargetTokens", 15000))
    rows = []
    for a in fleet.get("agents", []):
        entry = pathlib.Path(a.get("entryFile", "")).expanduser()
        entry_exists = entry.is_file()
        entry_bytes = entry.stat().st_size if entry_exists else 0
        sdir = pathlib.Path(a.get("skillsDir", "")).expanduser()
        skill_count = (
            sum(1 for e in sdir.iterdir() if e.is_dir() and not e.name.startswith("."))
            if sdir.is_dir()
            else 0
        )
        est_tokens = round(entry_bytes / 4) + skill_count * 40
        rows.append(
            {
                "id": a["id"],
                "name": a["name"],
                "quotaState": a.get("quotaState", "green"),
                "entryExists": entry_exists,
                "entryBytes": entry_bytes,
                "skillCount": skill_count,
                "estimatedPrefixTokens": est_tokens,
                "overBudget": est_tokens > target,
            }
        )
    return rows, target


def audit_skill_roi(days: int = 30) -> dict:
    cutoff = time.time() - days * 86400
    usage = collections.Counter()
    sessions_scanned = 0
    skill_pat = re.compile(r'"skill"\s*:\s*"([a-zA-Z0-9_.:-]+)"')

    projects_root = HOME / ".claude" / "projects"
    if projects_root.is_dir():
        for jf in projects_root.rglob("*.jsonl"):
            try:
                if jf.stat().st_mtime < cutoff:
                    continue
                sessions_scanned += 1
                with jf.open("r", encoding="utf-8", errors="ignore") as fh:
                    for line in fh:
                        if '"skill"' in line:
                            for m in skill_pat.finditer(line):
                                usage[m.group(1)] += 1
            except Exception:
                continue

    active_skills = []
    claude_skills = HOME / ".claude" / "skills"
    if claude_skills.is_dir():
        for d in sorted(claude_skills.iterdir()):
            if not d.is_dir() or d.name.startswith("."):
                continue
            sm = d / "SKILL.md"
            size_bytes = sm.stat().st_size if sm.is_file() else 0
            hits = usage.get(d.name, 0)
            active_skills.append(
                {
                    "name": d.name,
                    "bytes": size_bytes,
                    "uses30d": hits,
                    "status": "active-high" if hits >= 3 else ("active" if hits >= 1 else "zero-use-candidate"),
                }
            )
    active_skills.sort(key=lambda x: (-x["uses30d"], -x["bytes"]))
    zero_use = [s["name"] for s in active_skills if s["uses30d"] == 0]
    return {
        "windowDays": days,
        "sessionsScanned": sessions_scanned,
        "activeSkills": active_skills,
        "zeroUseCandidates": zero_use,
    }


def audit_model_registry() -> dict:
    reg_path = BRAIN_ROOT / "MODEL-REGISTRY.json"
    reg = read_json(reg_path, {})
    opencode_exe = shutil.which("opencode")
    live_models = set()
    probe_ok = False
    if opencode_exe:
        ok, out = run_cmd([opencode_exe, "models"], timeout=15)
        if ok:
            probe_ok = True
            live_models = {line.strip() for line in out.splitlines() if "/" in line}

    oc_cfg = reg.get("fleetModels", {}).get("opencode", {})
    primary = oc_cfg.get("primary", "")
    fallbacks = oc_cfg.get("fallbacks", [])
    tracked_free = [m for m in [primary] + fallbacks if m]

    status_map = {}
    deprecated = []
    for m in tracked_free:
        if not probe_ok:
            status_map[m] = "unverified"
        elif m in live_models:
            status_map[m] = "active"
        else:
            status_map[m] = "deprecated"
            deprecated.append(m)

    # Auto-fallback ONLY if primary free-tier model is deprecated and a live fallback exists
    auto_fallback_applied = None
    if probe_ok and primary and primary in deprecated and reg.get("refreshPolicy", {}).get("autoFallbackOnDeprecatedFreeTier"):
        for fb in fallbacks:
            if fb in live_models:
                oc_cfg["primary"] = fb
                oc_cfg["fallbacks"] = [x for x in fallbacks if x != fb]
                reg["lastVerifiedAt"] = datetime.date.today().isoformat()
                reg_path.write_text(json.dumps(reg, indent=2) + "\n", encoding="utf-8")
                auto_fallback_applied = {"from": primary, "to": fb}
                break
    elif probe_ok and reg_path.exists():
        reg["lastVerifiedAt"] = datetime.date.today().isoformat()
        reg_path.write_text(json.dumps(reg, indent=2) + "\n", encoding="utf-8")

    new_free_discovered = sorted(
        m for m in live_models if m.startswith("opencode/") and "free" in m and m not in tracked_free
    )
    ollama_live = sorted(m for m in live_models if m.startswith("ollama/"))

    return {
        "probeOk": probe_ok,
        "opencodePrimary": oc_cfg.get("primary", ""),
        "trackedStatus": status_map,
        "deprecated": deprecated,
        "autoFallbackApplied": auto_fallback_applied,
        "newFreeDiscovered": new_free_discovered,
        "ollamaLiveCount": len(ollama_live),
    }


def audit_lessons() -> dict:
    lessons_md = (BRAIN_ROOT / "LESSONS.md").read_text(encoding="utf-8") if (BRAIN_ROOT / "LESSONS.md").exists() else ""
    active = sum(1 for l in lessons_md.splitlines() if l.strip().startswith("- ["))
    pending_path = BRAIN_ROOT / "LESSONS-PENDING.jsonl"
    pending = (
        sum(1 for l in pending_path.read_text(encoding="utf-8").splitlines() if l.strip())
        if pending_path.exists()
        else 0
    )
    return {"active": active, "cap": 30, "pending": pending}


def audit_projects() -> list[dict]:
    ap_path = BRAIN_ROOT / "active-projects.md"
    if not ap_path.exists():
        return []
    rows = []
    for line in ap_path.read_text(encoding="utf-8").splitlines():
        t = line.strip()
        if not t.startswith("|"):
            continue
        cols = [c.strip() for c in t.split("|") if c.strip()]
        if len(cols) < 3 or cols[0].lower() == "project" or cols[0].startswith("---"):
            continue
        name = cols[0]
        p = pathlib.Path(cols[1].strip("`"))
        exists = p.is_dir()
        handoff_days = None
        if exists and (p / "HANDOFF.md").is_file():
            handoff_days = round((time.time() - (p / "HANDOFF.md").stat().st_mtime) / 86400, 1)
        git_dirty = None
        if exists and (p / ".git").exists():
            ok, out = run_cmd(["git", "-C", str(p), "status", "--porcelain"], timeout=4)
            git_dirty = len(out.splitlines()) if ok else None
        rows.append(
            {
                "project": name,
                "path": str(p),
                "exists": exists,
                "handoffAgeDays": handoff_days,
                "gitDirtyFiles": git_dirty,
            }
        )
    return rows


def render_markdown(snap: dict) -> str:
    lines = [
        "# Brain v2 - Weekly OS Health Report",
        "",
        f"- **Generated:** `{snap['generatedAt']}` (0 LLM tokens)",
        f"- **Prefix Alerts (> {snap['prefixTargetTokens']:,} tok):** `{snap['summary']['prefixAlerts']}` / `{len(snap['fleet'])}`",
        f"- **Lessons:** `{snap['lessons']['active']} / {snap['lessons']['cap']}` (`{snap['lessons']['pending']}` pending)",
        f"- **OpenCode Primary Free Model:** `{snap['models']['opencodePrimary']}` (probeOk=`{snap['models']['probeOk']}`, deprecated=`{len(snap['models']['deprecated'])}`)",
        "",
        "## 1. 5-Agent Prefix Budget",
        "| Agent | Quota | Entry | Skills | Est. Prefix Tokens | Status |",
        "| :--- | :--- | :---: | :---: | :---: | :---: |",
    ]
    for a in snap["fleet"]:
        st = "RED (>15k)" if a["overBudget"] else ("OK" if a["entryExists"] else "NOT SYNCED")
        lines.append(
            f"| {a['name']} | `{a['quotaState']}` | {'Yes' if a['entryExists'] else 'No'} | {a['skillCount']} | {a['estimatedPrefixTokens']:,} | `{st}` |"
        )

    lines += [
        "",
        f"## 2. Skill ROI (Last {snap['skillRoi']['windowDays']}d across {snap['skillRoi']['sessionsScanned']} Claude sessions)",
        "| Skill | Size (bytes) | Uses (30d) | Status |",
        "| :--- | :---: | :---: | :--- |",
    ]
    for s in snap["skillRoi"]["activeSkills"]:
        lines.append(f"| `{s['name']}` | {s['bytes']:,} | {s['uses30d']} | `{s['status']}` |")

    lines += [
        "",
        "## 3. Dynamic Model Registry Check",
        f"- **Tracked Free Models:** {', '.join(f'`{k}` ({v})' for k, v in snap['models']['trackedStatus'].items())}",
        f"- **Newly Discovered Free Candidates:** {', '.join(f'`{m}`' for m in snap['models']['newFreeDiscovered']) or 'None'}",
        f"- **Local Ollama Models Live:** `{snap['models']['ollamaLiveCount']}`",
        "",
        "## 4. Portfolio Pulse (`active-projects.md`)",
        "| Project | Exists | HANDOFF Age (days) | Git Dirty Files |",
        "| :--- | :---: | :---: | :---: |",
    ]
    for pr in snap["projects"]:
        hd = f"{pr['handoffAgeDays']}d" if pr["handoffAgeDays"] is not None else "n/a"
        gd = str(pr["gitDirtyFiles"]) if pr["gitDirtyFiles"] is not None else "n/a"
        lines.append(f"| {pr['project']} | {'Yes' if pr['exists'] else 'No'} | {hd} | {gd} |")

    lines += ["", "## 5. Actionable Recommendations"]
    for rec in snap["recommendations"]:
        lines.append(f"- {rec}")
    return "\n".join(lines) + "\n"


def main() -> int:
    fleet, target = audit_fleet_prefix()
    skill_roi = audit_skill_roi(30)
    models = audit_model_registry()
    lessons = audit_lessons()
    projects = audit_projects()

    recs = []
    over = [a["name"] for a in fleet if a["overBudget"]]
    if over:
        recs.append(f"Archive unused skills for {', '.join(over)} to bring prefix under {target:,} tokens.")
    if lessons["pending"] > 0:
        recs.append(f"Promote {lessons['pending']} pending lesson(s) from LESSONS-PENDING.jsonl and re-run 05-APPLY-BRAIN.sh --apply --agents.")
    if models["deprecated"]:
        recs.append(f"Deprecated OpenCode model(s) detected: {', '.join(models['deprecated'])}.")
    if models["newFreeDiscovered"]:
        recs.append(f"Review newly discovered OpenCode free model(s): {', '.join(models['newFreeDiscovered'][:4])}.")
    if skill_roi["zeroUseCandidates"]:
        recs.append(f"Consider tailoring/archiving zero-use skills (30d): {', '.join(skill_roi['zeroUseCandidates'][:6])}.")
    if not recs:
        recs.append("All systems green. No immediate maintenance required.")

    snapshot = {
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "prefixTargetTokens": target,
        "summary": {
            "prefixAlerts": len(over),
            "pendingLessons": lessons["pending"],
            "deprecatedModels": len(models["deprecated"]),
            "newFreeModels": len(models["newFreeDiscovered"]),
        },
        "fleet": fleet,
        "skillRoi": skill_roi,
        "models": models,
        "lessons": lessons,
        "projects": projects,
        "recommendations": recs,
    }

    OPS_DIR.mkdir(parents=True, exist_ok=True)
    (OPS_DIR / "health-snapshot.json").write_text(json.dumps(snapshot, indent=2) + "\n", encoding="utf-8")
    report_md = render_markdown(snapshot)
    (BRAIN_ROOT / "07-WEEKLY-OS-HEALTH.md").write_text(report_md, encoding="utf-8")

    print(f"Weekly OS Health Audit complete -> 07-WEEKLY-OS-HEALTH.md + ops/health-snapshot.json")
    print(f"  Prefix alerts: {len(over)} | Lessons: {lessons['active']}/{lessons['cap']} ({lessons['pending']} pending)")
    print(f"  OpenCode primary: {models['opencodePrimary']} (deprecated={len(models['deprecated'])}, new_free={len(models['newFreeDiscovered'])})")
    print(f"  Recommendations: {len(recs)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
