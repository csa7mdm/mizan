# Changelog

Mizan follows [semantic versioning](https://semver.org). Versions before 1.7.0 are described in the [GitHub releases](https://github.com/csa7mdm/mizan/releases).

## 1.7.0 (not released yet)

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
- Quota meter scans no longer block the dashboard
