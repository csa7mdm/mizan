<div align="center">
  <img src="docs/assets/mizan-hero-banner.jpg" alt="Mizan, a local control plane for AI coding agents" width="100%" />

  <h1>Mizan</h1>
  <p><strong>See what every AI coding agent did, in one log on your own machine.</strong></p>
  <p>Claude Code, Codex and Antigravity write to one local work log. Mizan shows what you asked for, which files changed and whether the last check really passed. No cloud, no account, no dependencies.</p>

  <p>
    <a href="https://github.com/csa7mdm/mizan/actions/workflows/ci.yml"><img src="https://github.com/csa7mdm/mizan/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://www.npmjs.com/package/mizan-os"><img src="https://img.shields.io/npm/v/mizan-os?style=flat-square&color=cb3837&logo=npm&logoColor=white" alt="npm" /></a>
    <a href="https://www.npmjs.com/package/mizan-os"><img src="https://img.shields.io/npm/dm/mizan-os?style=flat-square&color=0f766e&label=downloads" alt="npm monthly downloads" /></a>
    <a href="https://github.com/csa7mdm/mizan/stargazers"><img src="https://img.shields.io/github/stars/csa7mdm/mizan?style=flat-square&color=eab308&logo=github" alt="GitHub stars" /></a>
    <a href="https://scorecard.dev/viewer/?uri=github.com/csa7mdm/mizan"><img src="https://api.scorecard.dev/projects/github.com/csa7mdm/mizan/badge" alt="OpenSSF Scorecard" /></a>
    <a href="https://www.bestpractices.dev/projects/18978"><img src="https://www.bestpractices.dev/projects/18978/badge" alt="OpenSSF Best Practices" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT license" /></a>
    <a href="https://glama.ai/mcp/servers/csa7mdm/mizan"><img src="https://glama.ai/mcp/servers/csa7mdm/mizan/badges/score.svg" alt="Glama MCP score" height="20" /></a>
    <a href="https://www.tensorblock.co/mcp/servers/github-csa7mdm-mizan-64df7393"><img src="https://mcp-index.tensorblock.co/v1/servers/github-csa7mdm-mizan-64df7393/badge.svg" alt="Indexed on TensorBlock MCP Index" /></a>
  </p>

  <p>
    <a href="#install">Install</a> &middot;
    <a href="#the-work-log">Work log</a> &middot;
    <a href="#what-is-measured">Measurements</a> &middot;
    <a href="#limits">Limits</a> &middot;
    <a href="docs/wiki/01-Architecture-and-5-Agent-Fleet.md">Docs</a>
  </p>
</div>

**About 0.1 second per event** (median 97 ms, p95 109 ms, 40 runs on one Windows 11 PC) and **94% fixed prefix token reduction** (`50,644 -> 2,783` tokens across 5 agents). **The trade-off:** a line is protected from the moment Mizan seals it, not from the moment the agent writes it.

> If Mizan saves you tokens or catches skipped checks, [star the repo on GitHub](https://github.com/csa7mdm/mizan/stargazers) or book a [5-Day AI Spend & Exposure Snapshot](https://maqam.dev/advisory.html).

## Install

Needs [Node.js 24](https://nodejs.org) or newer.

```bash
npm install -g mizan-os
mizan connect
```

> **Using Mizan across your agents?** If `mizan log work` saved you a debugging loop, a [GitHub star](https://github.com/csa7mdm/mizan/stargazers) helps other multi-agent developers find it (and [open an issue](https://github.com/csa7mdm/mizan/issues/new) if an agent hook misses an event).

`mizan connect` lists the agents on your machine and asks which to connect. It shows each change first and keeps a dated backup of every file it edits. Codex then asks you to approve the new hook: type `/hooks` in its terminal, or open Settings > Hooks in the app.

<details>
<summary>Other ways to run it: npx, Docker, from source</summary>

```bash
# Try the dashboard without installing
npx mizan-os@latest start

# Hardened, non-root Alpine container
docker run -d -p 127.0.0.1:4321:4321 -v mizan-data:/data ghcr.io/csa7mdm/mizan:1.7.2
```

```bash
# macOS and Linux, from source
git clone https://github.com/csa7mdm/mizan.git ~/.claude/brain && cd ~/.claude/brain
bash ./bootstrap.sh --connect --sync-feed
```

```powershell
# Windows 11, from source; also installs the agents if you want them
git clone https://github.com/csa7mdm/mizan.git "$env:USERPROFILE\.claude\brain"
cd "$env:USERPROFILE\.claude\brain"
powershell -ExecutionPolicy Bypass -File .\bootstrap.ps1 -InstallAgents
```

Live hooks need the installed package. With `npx`, Mizan reads the logs Codex and Antigravity keep, and records nothing from Claude Code.
</details>

## The work log

An example:

```text
$ mizan log work

NEEDS A LOOK
  ! shop, Codex, 14:04: the last check failed

shop
  14:04         Codex              finished
      Fix the login redirect
      2 files changed  |  check: failed
  13:40         Claude Code        finished
      Add the invoice page
      5 files changed  |  check: passed
```

| Agent | Your request | Files | Checks and results | Approvals |
| :--- | :---: | :---: | :---: | :---: |
| Claude Code | yes | yes | yes | yes |
| Codex | yes | partly | yes | yes |
| Antigravity | yes | yes | yes | no such event |

- **Seen, read or claimed.** Every line says whether Mizan saw it happen, read it in the agent's own log, or was told by the model. If it says the tests passed and no test run was seen, the log says so.
- **Edits are detectable.** `mizan log verify` checks a hash chain over every sealed line.
- **It follows you.** `mizan log folder <dir>` shares the log between your machines, encrypted, through a folder you already sync.
- **Common secret formats are removed** before a line is written. The model's thinking and replies are never recorded.

Details: [docs/AGENT-LOG.md](docs/AGENT-LOG.md).

## The dashboard

`mizan start` opens a local control plane at `127.0.0.1:4321`.

<div align="center">
  <img src="docs/assets/mizan-action-center.gif" alt="Mizan Action Center Live Walkthrough" width="100%" />
</div>

<details>
<summary>Everything it does</summary>

- **Per-Project Isolated Cockpit (`Operate`):** Focuses on one project at a time with active-only tasks (`ops/boards/<slug>.json`, completed items archived behind a toggle), **Live Agent Screen** (real-time logs + `Pause` / `Resume` / tree-`Terminate` / direct `stdin` or directive input), and **1-Click Quick Actions** (`Proceed`, `Approve & Proceed`, `Submit`, or auto-extracted choices) whenever an agent pauses.
- **Interactive Multi-Model Space (`Arena`):** Talk 1-on-1 or compare 2–4 models side-by-side (`Claude Code`, `Codex CLI`, `OpenCode $0`, `Ollama $0`) via live SSE streaming, protected by **Quota Guard**, with **Promote Winner -> Project Task**.
- **Zero-Noise Blocker Detection & Auto-Discovery:** Combines `ops/session-hook.mjs` (Claude Code hooks), a **Stall Watchdog**, and **Live Session Auto-Discovery** (Antigravity + Claude Code transcripts) so blocked or silent agents surface immediately in the `NEEDS ATTENTION` banner.
- **Bilingual EN / Egyptian Arabic (`RTL`) + BiDi Fix:** Instant toggle between English and Egyptian founder-friendly Arabic with `<bdi dir="auto">` / `unicode-bidi: plaintext` isolation for mixed code/Arabic logs.
- **Remote Streamable HTTP MCP (`/mcp`):** Bearer-authenticated endpoint restricted to **5 safe Control-Plane tools** (zero shell execution) for ChatGPT & Claude Mobile via Cloudflare Tunnel or Tailscale Funnel.
- **Searchable `knowledge/` Playbooks + Unified `ops/ACTIVITY-LOG.jsonl`:** Curated Browser, Mobile (Android USB ADB / Wi-Fi Wireless Debugging / iOS), and Token-Optimal playbooks indexed in `hub-mcp` SQLite FTS5 with zero prefix-token increase.
- **Invalidated-on-Edit Verification Receipts & `AGENTS.md` Bloat Linter:** Every `Verify Diff` run stamps a SHA-256 git-tree receipt (`PASS` automatically flips to `STALE` if any file is edited afterward). Built-in linter warns when `AGENTS.md`/`CLAUDE.md` exceeds 150 lines or contains auto-generated directory trees.
- **Worktree Isolation, 10-Port Blocks & 3-Gram Loop Circuit Breaker:** Parallel workers launch in `.mizan-worktrees/<id>` with deterministic 10-port blocks (`MIZAN_PORT=4400, 4410...`), exFAT/WSL `/mnt/c` I/O guards, and a Circuit Breaker that kills workers on repeated errors, 3-gram action loops, or runtime cap.
- **Fail-Closed Federated Privacy Distiller (`ops/distill-lesson.mjs` + `ops/feed-sync.mjs`):** Zero-dependency 7-stage deterministic sanitizer (hard 16 KB cap, zero `--force` bypass flags, compiled secret regexes + Shannon entropy scanner, OS/WSL path & username stripping, prompt-injection & Base64/shell-pipe rejection) with built-in Node 24 **Ed25519 signing/verification** and 5 signed starter lessons in `feed/lessons/`.
- **Dynamic Drop-In Layout Plugins (`action-center/plugins/`):** Auto-discovered via `GET /api/plugins` (`atc-grid.js` Air-Traffic Ops multi-project radar + `tiling-split.js` 2x2 live agent panes).
- **Worktree Merge UI, Setup Wizard, `mizan` CLI & Air-Gapped Docker:** Merge/discard `.mizan-worktrees/*` from the browser, onboard fresh installs via the Setup Wizard, run `node bin/mizan.mjs start|connect|sync-feed|distill|doctor|bench|test`, or deploy air-gapped with `Dockerfile`, `docker-compose.yml`, and `ops/POLICY.example.json`.
- **Open-Bench-2027 (`open-bench/` & `mizan bench`):** Zero-dependency BYOK benchmark measuring tokens per **verified** pass (10 deterministic public tasks, code checkers only, unknown buckets stay `null`, PR-first submission validator in `.github/workflows/open-bench-pr.yml`, plus read-only `bench_summary` and local-only `bench_run_local` MCP tools). See [open-bench/README.md](open-bench/README.md).
</details>

## Tools for your agents (MCP)

`mizan connect` also gives each agent a local `stdio` MCP server with 8 tools:

| Tool | What it does |
| :--- | :--- |
| `mizan_report` | The model states what it did. Stored as a claim, not as proof. |
| `brain_search_lessons`, `brain_search_components` | Search your lessons and reusable components (SQLite FTS5). |
| `brain_get_ops_state`, `brain_log_decision` | Read the fleet's state, record a decision. |
| `brain_disk_guard` | Warn about low disk space and Git folders inside synced folders. |
| `bench_summary`, `bench_run_local` | Read or run the open benchmark with local or free models. |

## What is measured

| Claim | Result | Check it yourself |
| :--- | :--- | :--- |
| Agent log, connector and work log | 4 test files pass on Windows and Linux | `node --test ops/agent-log.test.mjs ops/work-log.test.mjs ops/agent-discovery.test.mjs ops/connect-tools.test.mjs` |
| Live Codex runs recorded from its log | 9 of 9 events in 3 runs | [release notes](docs/releases/v1.7.0.md) |
| Live Antigravity file edits recorded by the hook | 3 of 3 runs | [release notes](docs/releases/v1.7.0.md) |
| Live Codex approval requests recorded by the hook | 6 of 6, four accepted and two refused | [release notes](docs/releases/v1.7.0.md) |
| Live Antigravity commands recorded by the hook | 3 of 3, one passed and two failed | [release notes](docs/releases/v1.7.0.md) |
| Fixed prompt tokens per agent | 50,644 before, 278 to 2,986 after | One maintainer's setup, estimated; yours will differ |
| Cost per verified pass, by model | 10 public tasks | [open-bench](open-bench/README.md) |

## Architecture

```mermaid
flowchart TD
    Founder["Founder / Tech Lead"] --> AC["Mizan Action Center (127.0.0.1:4321)\nHost/Origin Guard + Bearer Auth + Tailscale"]

    subgraph Core["Single Source of Truth (~/.claude/brain)"]
        OPS["ops/ Live Control Bus\nFLEET-STATUS.json | BROADCAST.md\nDECISION-QUEUE.json | health-snapshot.json"]
        RULES["Rules & Memory\nAGENTS-CORE.md | LESSONS.md (<=30)\nMODEL-REGISTRY.json | active-projects.md"]
        MCP["hub-mcp/ (stdio-only, Node 24 SQLite FTS5)\nlessons, components, fleet state, decisions,\ndisk guard, benchmarks, mizan_report"]
    end

    AC <-->|"Live JSON State & Decisions"| OPS
    MCP <-->|"Zero-Network stdio JSON-RPC"| Fleet

    subgraph Fleet["5-Agent Coding Fleet (Desktop Apps + CLIs)"]
        AGY["Antigravity\nLead + Browser + MCP"]
        CC["Claude Code\nDeep Refactors + --worktree"]
        CDX["Codex CLI/App\nIndependent Review + Tests"]
        OC["OpenCode Free Tier\n$0 Boilerplate (Verify-Gated)"]
        CUR["Cursor Entry Plan\nTight Quota (yellow-conserve)"]
    end

    RULES -->|"05-APPLY-BRAIN.sh (Copy, No Symlinks)"| Fleet
    OPS <--> Fleet
```

<details>
<summary>How it recovers from failures</summary>

```mermaid
flowchart LR
    F["Anomaly / CI Fail / Stall"] --> L1["Layer 1: Deterministic Guard (0 Tokens)\noxlint | gitleaks | check:rls | pnpm audit"]
    L1 --> L2["Layer 2: Bounded Recovery (Max 2 Tries)\nquiet-run error tail -> recipe -> verify"]
    L2 -->|Green| L3["Layer 3: Sandboxed Kaizen\n1-sentence lesson -> LESSONS.md (<=30)"]
    L2 -->|Still Failing| ESC["Hard Stop -> ops/DECISION-QUEUE.json\nExact logs + 1 recommendation"]
```
</details>

## Limits

- Someone who controls your machine can rebuild the log's chain. A copy on a second machine is what exposes that.
- The Codex app often edits files through shell commands, so its file list can be incomplete.
- Cursor and OpenCode get the MCP tools, but their work is not logged yet.
- macOS is tested only in CI.

## Contributing

Start with [CONTRIBUTING.md](CONTRIBUTING.md) or a [good first issue](https://github.com/csa7mdm/mizan/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). Ask in [Discussions](https://github.com/csa7mdm/mizan/discussions). Report security problems [privately](SECURITY.md).

Mizan is MIT licensed. Team features such as SSO, shared storage and policy controls are planned as a separate edition and are not available today. The eight guides are in [docs/wiki](docs/wiki/).

<!-- maqam-suite:start -->
## Part of the Maqam Local-First Suite

| Tool | What It Solves | Quickstart |
| :--- | :--- | :--- |
| [mizan](https://github.com/csa7mdm/mizan) *(this repo)* | 94% fewer prefix tokens across 5 AI coding agents (Node 24 + SQLite FTS5 MCP) | `npx mizan-os` |
| [a2a-gateway](https://github.com/csa7mdm/a2a-gateway) | 973.6 RPS in 13.5 MB RAM Rust A2A v1.0 + MCP 2.0 edge gateway | `cargo install a2a-gateway` |
| [DotNetDevMCP](https://github.com/csa7mdm/DotNetDevMCP) | 32 Roslyn compiler-backed .NET 10 tools for AI coding agents | `dotnet tool install -g DotNetDevMCP` |
| [langextract-core](https://github.com/csa7mdm/langextract-core) | 153x faster zero-unsafe Rust source grounding (Arabic + CJK) | `pip install langextract-core` |
| [maqam-proof](https://github.com/csa7mdm/maqam-proof) | Offline zero-knowledge Proof-of-Creation (Rust + WASM + RFC 3161) | [maqam.dev](https://maqam.dev) |
| [maqam-pulse](https://github.com/csa7mdm/maqam-pulse) | 801 KB pure-Rust zero-crate Win11 calm monitor & WASAPI spectrum | [Releases](https://github.com/csa7mdm/maqam-pulse/releases) |
| [rust-dev-mcp](https://github.com/csa7mdm/rust-dev-mcp) | 331.5 KB pure-Rust zero-dep MCP server for Rust codebases | `cargo install rust-dev-mcp` |

Built in Cairo by [Ahmed Mustafa](https://github.com/csa7mdm) · [maqam.dev](https://maqam.dev)
<!-- maqam-suite:end -->
