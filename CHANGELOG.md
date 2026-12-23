# Changelog

Mizan follows [semantic versioning](https://semver.org). Versions before 1.6.0 are described in the [GitHub releases](https://github.com/csa7mdm/mizan/releases).

## 1.7.2 (2026-12-23)

`mizan plan` works from npm. See the [release notes](docs/releases/v1.7.2.md).

### Fixed
- `mizan plan` works from the npm package. The planner's source was missing from it. The command needs Rust, builds on first use, and keeps its files in Mizan's data folder
- `mizan qa` no longer reports two failures for files that are not in the public version

### Removed
- `mizan performance` and its skill file. The script behind them was never in the public version, so the command always failed. Use `mizan plan`

## 1.7.1 (2026-12-23)

The approval gate now reads Arabic. See the [release notes](docs/releases/v1.7.1.md).

### Fixed
- The approval gate stops Arabic requests to publish, send, push, merge, deploy, delete or pay. Before this, it only read English words
- The task picker and the read-only check understand Arabic

### Known limits
- The Arabic check is a word list. It can miss a new phrasing, and it can stop a harmless question that names one of these actions

## 1.7.0 (2026-12-22)

One local work log for Claude Code, Codex and Antigravity. See the [release notes](docs/releases/v1.7.0.md).

### Added
- `mizan log work`, `verify`, `show`, `folder`, `key` and `join`
- A chooser in `mizan connect`, plus `--hooks` and Antigravity support
- `mizan agents discover` and the `mizan_report` MCP tool
- `mizan persona` and `mizan guard`

### Changed
- `mizan connect` without options lists agents instead of connecting them all

### Fixed
- npm installs keep their data in the user's folder instead of the package folder
- `mizan agents discover` finds commands installed through a link (npm and Homebrew on macOS and Linux)
- Very long requests no longer slow the log hook, and odd model reports no longer stop it
- Patterns and names flagged by CodeQL in the settings, feed and backup tools
- Quota meter scans no longer block the dashboard
- Mizan no longer overwrites a settings file it cannot read when you switch an MCP server or install a pack

## 1.6.0 (2026-12-14)

### Added
- `mizan` disk guard: warns about low disk space and heavy write activity by agents
- Open-Bench-2027 and `mizan bench`
- Phone companion page at `/companion`
- Templates for CasaOS, Umbrel and Homebrew

### Fixed
- `brain_search_components` reads only catalogs inside the Mizan folder by default
