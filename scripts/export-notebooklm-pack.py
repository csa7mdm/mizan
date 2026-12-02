#!/usr/bin/env python3
"""Export a clean, curated NotebookLM Source Pack from Mizan (0 LLM tokens).

Bundles non-secret architecture, wiki, lessons, decisions, and weekly health into
_scratch/notebooklm-pack/ so you can upload 2 clean Markdown files to NotebookLM
for Audio Overviews (podcasts), Mind Maps, Study Guides, and cited Q&A.
"""
import datetime
import pathlib
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
BRAIN_ROOT = SCRIPT_DIR.parent
OUT_DIR = BRAIN_ROOT / "_scratch" / "notebooklm-pack"


def safe_read(p: pathlib.Path) -> str:
    try:
        return p.read_text(encoding="utf-8", errors="replace").strip()
    except Exception:
        return ""


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    today = datetime.date.today().isoformat()

    # Pack 1: Architecture, Wiki & Brand Spec (Public-safe product knowledge)
    arch_parts = [f"# Mizan — Architecture, Wiki & Brand Pack ({today})\n"]
    for rel in [
        "README.md",
        "growth/BRAND-AND-PSYCHOLOGY-SPEC.md",
        "06-VENTURE-OS/SELF-HEALING-PLAYBOOK.md",
        "06-VENTURE-OS/MONITORING-SPEC.md",
    ]:
        txt = safe_read(BRAIN_ROOT / rel)
        if txt:
            arch_parts.append(f"\n---\n## SOURCE: {rel}\n\n{txt}\n")

    wiki_dir = BRAIN_ROOT / "docs" / "wiki"
    if wiki_dir.is_dir():
        for wf in sorted(wiki_dir.glob("*.md")):
            arch_parts.append(f"\n---\n## SOURCE: docs/wiki/{wf.name}\n\n{safe_read(wf)}\n")

    pack1 = OUT_DIR / "01-mizan-architecture-and-wiki.md"
    pack1.write_text("\n".join(arch_parts), encoding="utf-8")

    # Pack 2: Live Operational Evidence, Lessons & Founder Story (For Podcasts & Case Studies)
    ops_parts = [f"# Mizan — Live Metrics, Lessons & Story Pack ({today})\n"]
    for rel in [
        "07-WEEKLY-OS-HEALTH.md",
        "LESSONS.md",
        "ops/DECISIONS.md",
        "growth/social-media-agent/FOUNDER-STORY-CHECKLIST.md",
    ]:
        txt = safe_read(BRAIN_ROOT / rel)
        if txt:
            ops_parts.append(f"\n---\n## SOURCE: {rel}\n\n{txt}\n")

    pack2 = OUT_DIR / "02-mizan-metrics-lessons-and-story.md"
    pack2.write_text("\n".join(ops_parts), encoding="utf-8")

    print(f"NotebookLM Source Pack exported to: {OUT_DIR}")
    print(f"  1. {pack1.name} ({pack1.stat().st_size:,} bytes)")
    print(f"  2. {pack2.name} ({pack2.stat().st_size:,} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
