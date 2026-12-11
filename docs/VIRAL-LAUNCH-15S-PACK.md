# Mizan v1.5.0 Viral Launch Pack (15-Second Proof Clip + Directory Payloads)

## 1. 15-Second Demo Video / GIF Storyboard (`<= 15s`, 1080p 60fps / 16:9 + 1:1)

**Hook:** One command -> multi-agent SQLite FTS5 MCP + Action Center + `/companion` PWA + instant shareable token-savings card.

| Window | Visual Frame | Exact Command / Action | On-Screen Caption |
|---|---|---|---|
| **0.0s - 4.0s** | Clean terminal (dark theme, 18pt font) | `docker run -d -p 4321:4321 -v mizan:/data ghcr.io/csa7mdm/mizan:1.5.0` | `1 command. 0 deps. ARM64 + AMD64.` |
| **4.0s - 9.0s** | Terminal runs live ROI & share card generator | `npx mizan-os optimize --share` | `94% prefix cut. Verifiable local telemetry.` |
| **9.0s - 13.0s** | Split view: Desktop Action Center (`:4321`) + Mobile `/companion` PWA (QR paired) | Tap 1-click Approve / Fleet status pulse on phone | `Control Claude, Codex, Cursor & AGY from your phone.` |
| **13.0s - 15.0s** | End card (clean dark card) | `github.com/csa7mdm/mizan` | `MIT / Apache-2.0 Core. Self-hosted. Local-first.` |

### One-Line Capture & GIF/MP4 Export (Windows `ffmpeg`)
```powershell
# Convert recorded 15s capture (mizan-15s-raw.mp4) -> social MP4 (H.264) + crisp 12fps palette GIF for HN/Reddit/README
ffmpeg -y -i mizan-15s-raw.mp4 -t 15 -vf "scale=1280:-2:flags=lanczos" -c:v libx264 -pix_fmt yuv420p -movflags +faststart mizan-15s-demo.mp4
ffmpeg -y -i mizan-15s-demo.mp4 -vf "fps=12,scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" mizan-15s-demo.gif
```

---

## 2. Show HN Copy (Human-Only Final Submit: `https://news.ycombinator.com/submit`)

- **Title:** `Show HN: Mizan 1.5 - Zero-dependency local-first MCP memory hub and multi-agent OS (Node 24 + SQLite)`
- **URL:** `https://github.com/csa7mdm/mizan`
- **First Comment (post immediately after submitting):**
  > Built Mizan because running Claude Code, Codex, Cursor, and Antigravity side-by-side kept burning 70-80% of my token budget on repeated context prefixes and stale session drift.
  >
  > v1.5.0 ships as a single zero-dependency Node 24 package (`npx mizan-os start`) and a multi-arch container (`ghcr.io/csa7mdm/mizan:1.5.0`, linux/amd64 + linux/arm64) with:
  > - Built-in SQLite WAL + FTS5 MCP server (stdio + remote `/mcp`) cutting fixed prompt prefixes up to 94%
  > - `/companion` mobile PWA with 60s offline QR pairing + RFC 6238 TOTP
  > - `mizan optimize --share` for reproducible local token/cost telemetry cards
  > - CasaOS, Umbrel, and Homebrew (`brew install csa7mdm/tap/mizan`) templates
  >
  > Everything runs 100% local-first with zero telemetry phoning home. Happy to answer questions on SQLite WAL concurrency, zero-dep QR/TOTP, or multi-agent quota routing.

---

## 3. r/selfhosted Copy (Human-Only Final Submit: `https://www.reddit.com/r/selfhosted/submit`)

- **Title:** `Mizan v1.5.0: Self-hosted, zero-dependency multi-agent orchestration & SQLite FTS5 MCP hub (ARM64/AMD64, CasaOS/Umbrel, mobile /companion PWA)`
- **Body:**
  > I built **Mizan** to self-host shared memory, quota routing, and approvals across multiple coding agents (Claude Code, Codex, Cursor, OpenCode, Ollama) without paying for a cloud orchestrator or bloating Docker images.
  >
  > **Stack:** Pure Node 24 (zero runtime npm dependencies) + built-in `node:sqlite` (WAL + FTS5). Multi-arch image (`linux/amd64` + `linux/arm64`) ready for Raspberry Pi, Homelab, CasaOS, and Umbrel.
  >
  > **Quickstart:**
  > `docker run -d -p 4321:4321 -v mizan_data:/data ghcr.io/csa7mdm/mizan:1.5.0`
  >
  > **What's new in v1.5.0:**
  > - `/companion` mobile PWA with zero-dep offline QR + TOTP pairing
  > - `mizan optimize --share` local token-budget analyzer
  > - CasaOS / Umbrel 1-click compose templates + Homebrew tap
  >
  > Repo: https://github.com/csa7mdm/mizan (100% local-first, zero external telemetry).

---

## 4. Standardized Directory Submission Payload (Pre-Filled Targets)

- **Name:** `Mizan Brain Hub (mizan-os)`
- **Tagline (<= 80 chars):** `Zero-dependency local-first MCP memory hub & multi-agent orchestration OS.`
- **Repo URL:** `https://github.com/csa7mdm/mizan`
- **npm Package:** `mizan-os` (`v1.5.0`)
- **Docker Image:** `ghcr.io/csa7mdm/mizan:1.5.0` (`linux/amd64`, `linux/arm64`)
- **MCP Registry ID:** `io.github.csa7mdm/mizan`
- **Short Description:** `Local-first multi-agent orchestration OS and SQLite WAL/FTS5 MCP server (stdio + remote HTTP) built on pure Node 24 with zero runtime dependencies. Includes /companion mobile PWA, offline QR/TOTP pairing, and multi-arch Docker support for self-hosting.`
- **Target Directories:**
  1. PulseMCP: `https://www.pulsemcp.com/servers`
  2. MCP.so: `https://mcp.so/submit`
  3. Selfh.st: `https://selfh.st/apps/`
  4. Node Weekly: `https://nodeweekly.com`
  5. TLDR Dev: `https://tldr.tech/submit`
