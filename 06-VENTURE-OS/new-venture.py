#!/usr/bin/env python3
"""Bootstrap a Three-Workspace Venture Triad from Brain v2 templates in < 5 seconds.

Usage:
  python new-venture.py <slug> --domain="<industry>" --region="EG" [--out <base-dir>] [--no-register]
"""
import argparse
import datetime
import os
import pathlib
import re
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
BRAIN_ROOT = SCRIPT_DIR.parent
TEMPLATES_DIR = SCRIPT_DIR / "templates"
ACTIVE_PROJECTS_PATH = BRAIN_ROOT / "active-projects.md"


def slug_to_title(slug: str) -> str:
    return " ".join(part.capitalize() for part in re.split(r"[-_]+", slug) if part)


def validate_slug(slug: str) -> str:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,40}", slug):
        raise SystemExit(
            f"ERROR: invalid slug '{slug}'. Use lowercase letters, digits, and hyphens (2-41 chars)."
        )
    return slug


def render_tree(src_root: pathlib.Path, dst_root: pathlib.Path, tokens: dict[str, str]) -> int:
    created = 0
    for src_path in sorted(src_root.rglob("*")):
        rel = src_path.relative_to(src_root)
        dst_path = dst_root / rel
        if src_path.is_dir():
            dst_path.mkdir(parents=True, exist_ok=True)
            continue
        dst_path.parent.mkdir(parents=True, exist_ok=True)
        content = src_path.read_text(encoding="utf-8")
        for key, val in tokens.items():
            content = content.replace(key, val)
        dst_path.write_text(content, encoding="utf-8")
        created += 1
    return created


def register_in_active_projects(title: str, slug: str, domain: str, region: str, dirs: dict[str, pathlib.Path]) -> bool:
    if not ACTIVE_PROJECTS_PATH.exists():
        return False
    current = ACTIVE_PROJECTS_PATH.read_text(encoding="utf-8")
    if f"`{dirs['platform']}`" in current:
        return False
    rows = [
        f"| {title} Platform | `{dirs['platform']}` | Venture Triad Hub ({domain}, {region}) | Bootstrapped via Brain v2 `new-venture.py`. |",
        f"| {title} Social Media | `{dirs['social']}` | Markdown ops, `CONTENT-QUEUE.md` | Triad growth workspace; syncs via `channel/`. |",
        f"| {title} Startup Advisor | `{dirs['advisor']}` | Markdown ops, `PIPELINE.md`, `channel/` | Triad funding/BD workspace; bidirectional sync. |",
    ]
    sep = "" if current.endswith("\n") else "\n"
    ACTIVE_PROJECTS_PATH.write_text(current + sep + "\n".join(rows) + "\n", encoding="utf-8")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="Create a Brain v2 Three-Workspace Venture Triad.")
    parser.add_argument("slug", help="Short lowercase slug (e.g. qa-scout)")
    parser.add_argument("--domain", default="Software / SaaS", help="Industry or product domain")
    parser.add_argument("--region", default="EG", help="Primary market region (e.g. EG, MENA, Global)")
    default_out = os.environ.get("BRAIN_VENTURES_DIR")
    if not default_out:
        legacy = pathlib.Path(r"~/ventures")
        default_out = str(legacy) if legacy.is_dir() else str(pathlib.Path.home() / "ventures")
    parser.add_argument("--out", default=default_out, help="Parent directory for the 3 workspaces")
    parser.add_argument("--no-register", action="store_true", help="Skip appending to ~/.claude/brain/active-projects.md")
    args = parser.parse_args()

    slug = validate_slug(args.slug.strip().lower())
    title = slug_to_title(slug)
    out_root = pathlib.Path(args.out).resolve()
    today = datetime.date.today().isoformat()

    dirs = {
        "platform": out_root / f"{slug}-platform",
        "social": out_root / f"{slug}-social-media-manager",
        "advisor": out_root / f"{slug}-startup-partnership-advisor",
    }

    existing = [str(p) for p in dirs.values() if p.exists()]
    if existing:
        raise SystemExit("ERROR: target directory already exists:\n  " + "\n  ".join(existing))

    tokens = {
        "{{SLUG}}": slug,
        "{{TITLE}}": title,
        "{{DOMAIN}}": args.domain,
        "{{REGION}}": args.region,
        "{{DATE}}": today,
        "{{PLATFORM_DIR}}": str(dirs["platform"]),
        "{{SOCIAL_DIR}}": str(dirs["social"]),
        "{{ADVISOR_DIR}}": str(dirs["advisor"]),
    }

    total_files = 0
    total_files += render_tree(TEMPLATES_DIR / "platform", dirs["platform"], tokens)
    total_files += render_tree(TEMPLATES_DIR / "social-media-manager", dirs["social"], tokens)
    total_files += render_tree(TEMPLATES_DIR / "startup-partnership-advisor", dirs["advisor"], tokens)

    # Create standard empty folders
    (dirs["platform"] / "_scratch").mkdir(parents=True, exist_ok=True)
    (dirs["platform"] / "_archive").mkdir(parents=True, exist_ok=True)
    (dirs["social"] / "briefs").mkdir(parents=True, exist_ok=True)

    registered = False
    if not args.no_register:
        registered = register_in_active_projects(title, slug, args.domain, args.region, dirs)

    print(f"Created Venture Triad '{title}' ({slug}) -> {total_files} files")
    print(f"  Platform: {dirs['platform']}")
    print(f"  Social:   {dirs['social']}")
    print(f"  Advisor:  {dirs['advisor']}")
    print(f"  Registered in active-projects.md: {registered}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
