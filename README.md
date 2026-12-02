<div align="center">
  <img src="docs/assets/mizan-hero-banner.jpg" alt="Mizan — Local-First Multi-Agent Control Plane" width="100%" />

  <br />
  <br />

  <h1>Mizan</h1>
  <p><strong>Stop juggling 5 AI coding terminals, burning 50k+ prefix tokens per turn, and exposing localhost dashboards.</strong></p>
  <p><strong>Mizan</strong> is a <strong>zero-dependency, local-first control plane &amp; 4-tool <code>stdio</code> SQLite FTS5 MCP hub</strong> that unifies <strong>Claude Code</strong>, <strong>Codex</strong>, <strong>Cursor</strong>, <strong>OpenCode</strong>, and <strong>Antigravity</strong> under one calm, hardened, fair-quota operating system.</p>

  <p>
    <a href="https://github.com/csa7mdm/mizan/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/csa7mdm/mizan/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/Node.js-24%2B%20Zero--Dep-38bdf8?style=flat-square&logo=node.js&logoColor=white" alt="Node 24 Zero-Dep" />
    <img src="https://img.shields.io/badge/MCP-4--Tool%20stdio%20FTS5-d4a853?style=flat-square" alt="4-Tool stdio MCP" />
    <img src="https://img.shields.io/badge/Security-DNS%20Rebind%20%2B%20CSRF%20%2B%20Bearer-ef4444?style=flat-square" alt="Security Hardened" />
    <img src="https://img.shields.io/badge/Audit%20Cost-0%20LLM%20Tokens-a855f7?style=flat-square" alt="0 LLM Tokens" />
  </p>

  <p>
    <a href="#-see-it-in-action-5-second-walkthrough">Live Demo</a> &middot;
    <a href="#-who-is-mizan-for-real-use-cases">Use Cases</a> &middot;
    <a href="#-30-second-quickstart">Quickstart</a> &middot;
    <a href="#-architecture">Architecture</a> &middot;
    <a href="#-security-localhost-is-not-safe">Security</a> &middot;
    <a href="#-mizan-oss-vs-mizan-enterprise">Enterprise</a> &middot;
    <a href="docs/wiki/01-Architecture-and-5-Agent-Fleet.md">Full Wiki</a>
  </p>
</div>

---

## See It in Action (5-Second Walkthrough)

One hardened local web UI (`127.0.0.1:4321`, zero npm packages, zero build step) giving you **Fleet-Wide Broadcast**, **Hierarchical Projects &rarr; Active Agents**, **1-Click Quota Shifting (`Green / Yellow / Red`)**, **Human-in-the-Loop Decision Queue**, and **30-Day Skill ROI**:

<div align="center">
  <img src="docs/assets/mizan-action-center.gif" alt="Mizan Action Center Live Walkthrough" width="100%" />
</div>

---

## The Problem (Measured on Real Multi-Agent Workflows)

If you use **Claude Code + Cursor + Codex + OpenCode + Antigravity** together, coding is no longer the bottleneck. **Orchestration, silent token burn, and localhost security are.**

| Measured Pain Point | Typical Multi-Agent Setup | With Mizan | Result |
| :--- | :---: | :---: | :--- |
| **Skill / Prefix Bloat** | `1,200+` scanned skills (`50k+` tok/turn) | **`6`–`11` active skills (`< 3k` tok)** | **~94% fixed prefix cut** |
| **Quota & Plan Exhaustion** | Hit weekly/entry caps blindly mid-task | **1-Click `Green / Yellow / Red` + Fallback Chain** | Cache-safe `HANDOFF.md` shifts |
| **Localhost Security** | Open `127.0.0.1` dashboards & HTTP MCPs | **Strict `Host/Origin` (`403`) + Bearer (`401`) + `stdio` MCP** | Blocks DNS Rebinding & CSRF |
| **Repeated Agent Mistakes** | Same bugs across 5 separate chat histories | **30-Lesson Cap (`LESSONS.md`) + FTS5 Search** | Shared cross-agent memory |
| **Weekly Maintenance Cost** | Manual reviews or expensive LLM audits | **`0` LLM tokens (`weekly-health.py`)** | Automated Skill ROI + Model probe |

---

## Who Is Mizan For? (Real Use Cases)

| Use Case | How You Use Mizan | Immediate Win |
| :--- | :--- | :--- |
| **Solo Founders & Indie Hackers** | Run `new-venture.py` to stamp out a linked **Platform + Social Media + Partnerships Triad** in `< 1s`, with raw milestone logging (`STORY_AND_PITCH_LOG.md`). | Ship products, marketing, and BD in lockstep without polluting coding chats. |
| **Multi-Agent Power Users** | Sync one `AGENTS-CORE.md` + `LESSONS.md` to **all 5 agents** (including a `<= 30`-line Cursor conservation rule and `$0` OpenCode Free Tier offloading). | Stop copy-pasting rules across 5 tools and stop burning paid quota on boilerplate. |
| **Security-Conscious Engineers** | Run the **4-tool `stdio` Hub MCP** (zero open ports) + **Hardened Action Center** (DNS Rebinding & CSRF blocked by default) + Tailscale E2EE mobile access. | Full remote control from your phone with zero cloud relays seeing your code. |
| **AI-Native Engineering Teams** | Enforce `Pre-Flight Kickoff Gate`, `DECISION-QUEUE.json`, static RLS/secret guards (`check:rls`, `gitleaks`, `oxlint`), and weekly 0-token Skill ROI audits. | Eliminate over-parallelization collisions and runaway API spend across teams. |

---

## 30-Second Quickstart

**Prerequisites:** Node.js `24+` (uses built-in `node:sqlite` FTS5 &mdash; zero `npm install` needed!) and Python `3.10+`.

### Option A: Windows 11 (Zero-AI Bootstrapper)
```powershell
git clone https://github.com/csa7mdm/mizan.git "$env:USERPROFILE\.claude\brain"
cd "$env:USERPROFILE\.claude\brain"

# Installs missing prerequisites (winget) + optional CLI agents + syncs fleet + schedules weekly audit
powershell -ExecutionPolicy Bypass -File .\bootstrap.ps1 -InstallAgents
```

### Option B: macOS / Linux (Zero-AI Bootstrapper)
```bash
git clone https://github.com/csa7mdm/mizan.git ~/.claude/brain
cd ~/.claude/brain

# Installs missing prerequisites (brew/apt) + optional CLI agents + syncs fleet + weekly cron audit
bash bootstrap.sh --install-agents
```

### Option C: Instant Run (Zero Dependencies — Already Have Node 24 + Python 3)
```bash
git clone https://github.com/csa7mdm/mizan.git ~/.claude/brain
cd ~/.claude/brain

# 1. Start the hardened Action Center (auto-generates gitignored Bearer token in ops/.ac-token)
node action-center/server.mjs

# 2. Verify the 4-tool stdio SQLite FTS5 Hub MCP
node hub-mcp/selftest.mjs

# 3. Connect Hub MCP to Claude Code (or add hub-mcp/index.mjs to Cursor / OpenCode / Antigravity)
claude mcp add brain-hub -- node "$HOME/.claude/brain/hub-mcp/index.mjs"

# 4. Run your first 0-token Weekly Health & Skill ROI Audit
python scripts/weekly-health.py
```

---

## Architecture

One local source of truth (`~/.claude/brain`) coordinates all 5 Desktop Apps & CLIs via structured `ops/` files and a 4-tool `stdio` MCP server.

```mermaid
flowchart TD
    Human["Founder / Engineer"] --> AC["Mizan Action Center (127.0.0.1:4321)\nHost/Origin Guard + Bearer Auth + Tailscale"]

    subgraph Core["Single Source of Truth (~/.claude/brain)"]
        OPS["ops/ Live Command Bus\nFLEET-STATUS.json | BROADCAST.md\nDECISION-QUEUE.json | health-snapshot.json"]
        RULES["Rules & Capped Memory\nAGENTS-CORE.md | LESSONS.md (<=30)\nMODEL-REGISTRY.json | active-projects.md"]
        MCP["hub-mcp/ (stdio-only, Node 24 SQLite FTS5)\nbrain_search_lessons | brain_search_components\nbrain_get_ops_state | brain_log_decision"]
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

### 3-Layer Bounded Self-Healing (Kaizen Loop)

```mermaid
flowchart LR
    F["CI Fail / Subagent Stall / Drift"] --> L1["Layer 1: Deterministic Guard (0 Tokens)\noxlint | gitleaks | check:rls | pnpm audit"]
    L1 --> L2["Layer 2: Bounded Recovery (Max 2 Tries)\nerror tail -> known recipe -> verify"]
    L2 -->|Green| L3["Layer 3: Sandboxed Kaizen\n1-sentence rule -> LESSONS.md (<=30)"]
    L2 -->|Still Failing| ESC["Hard Stop -> ops/DECISION-QUEUE.json\nExact logs + 1 recommendation"]
```

---

## Security: "Localhost Is Not Safe"

Most local AI dashboards and HTTP MCP servers assume `127.0.0.1` is trusted &mdash; making them trivial targets for browser **DNS Rebinding** and **CSRF** attacks. Mizan hardens every boundary out of the box:

- **DNS Rebinding Guard (`403 Forbidden`):** Rejects any `Host` outside `127.0.0.1`, `localhost`, `[::1]`, Tailscale (`100.64.0.0/10`), or `*.ts.net`.
- **CSRF Guard (`403 Forbidden`):** Rejects any cross-site `Origin` header.
- **Timing-Safe Bearer Auth (`401 Unauthorized`):** Random 48-char hex token in gitignored `ops/.ac-token`, checked via `crypto.timingSafeEqual`.
- **`stdio`-Only MCP:** `hub-mcp` opens **zero network ports** and strictly sandboxes file access.
- **Private Mobile Access:** Use **Tailscale** (`BRAIN_AC_TAILSCALE=1`) for E2EE WireGuard access + optional push-only webhooks (`ntfy.sh`) that transmit **only** Decision ID and title (zero code/secrets).

---

## Mizan OSS vs. Mizan Enterprise

| Feature | Mizan OSS (MIT — This Repo) | Mizan Enterprise (AAA Corporate) |
| :--- | :---: | :---: |
| **5-Agent Fleet Sync & Pre-Flight Gate** | Included | Included |
| **Hardened Action Center + Tailscale Mobile** | Included | Included + SSO / SAML / RBAC |
| **4-Tool `stdio` Hub MCP (SQLite FTS5)** | Included | Shared Team Postgres / Vector Hub |
| **Weekly 0-Token Health & Skill ROI Audit** | Included | Org-Wide FinOps & Spend Caps |
| **Venture Triad Bootstrap + Static RLS Guards** | Included | Policy-as-Code + Immutable Audit Logs |
| **Deployment & Compliance** | Local-First | Air-Gapped / On-Prem + SOC 2 / ISO 27001 Readiness |

---

## Documentation Wiki

Dive deeper into every subsystem in [`docs/wiki/`](docs/wiki/):

1. [Architecture & 5-Agent Fleet](docs/wiki/01-Architecture-and-5-Agent-Fleet.md)
2. [Zero-AI Quickstart (Windows 11)](docs/wiki/02-Zero-AI-Quickstart-Windows.md)
3. [Action Center & Hardened Mobile Control](docs/wiki/03-Action-Center-and-Mobile-Control.md)
4. [4-Tool Local Hub MCP Server](docs/wiki/04-Hub-MCP-Server.md)
5. [Venture Triad & Zero-Cost Static Guards](docs/wiki/05-Venture-Triad-and-Static-Guards.md)
6. [Token Discipline, Kaizen & Skill ROI](docs/wiki/06-Token-Discipline-and-Skill-ROI.md)
7. [Security & Threat Model](docs/wiki/07-Security-Model.md)
8. [Private-to-Public OSS & Enterprise Extraction Guide](docs/wiki/08-Private-to-Public-Extraction-Guide.md)

---

## Philosophy Behind the Name

**Mizan** (*"Balance / Scale"*, pronounced *Mee-zan* &middot; `ミザン` &middot; `Мизан`) bridges three engineering traditions: the structural stillness of Ancient Egyptian *Ma'at*, the fair-measure precision of Islamic *Al-Mizan* (*Mizan al-Hikma*), and Japanese Zen *Ma* (intentional negative space) &amp; *Kaizen* (continuous improvement).

If Mizan saves you tokens, time, or terminal chaos, **consider starring the repo** and opening an issue or PR!
