# 01 — Architecture & 5-Agent Fleet

Mizan operates as a **Single Source of Truth** (`~/.claude/brain`) that compiles and propagates lean instructions, active lessons, and live fleet state to 5 complementary AI coding agents on one workstation.

## The 5-Agent Fleet Topology

| Agent | Surface | Primary Superpower | Quota Tier | Sync Target |
| :--- | :--- | :--- | :---: | :--- |
| **Antigravity (`agy`)** | Desktop App + Browser + MCP | Lead Coordinator, Browser QA, MCP Ops, Workflows | `capped-pro` | `~/.gemini/GEMINI.md` |
| **Claude Code** | Terminal / Desktop (`--worktree`) | Deep multi-file engineering, path-scoped stack rules | `capped-pro` | `~/.claude/CLAUDE.md` |
| **Codex CLI / App** | Desktop App + CLI | Independent second-opinion code & security review | `capped-pro` | `~/.codex/AGENTS.md` |
| **OpenCode** | CLI (`v2.4+`) | `$0` boilerplate, templates, mocks, docs (verify-gated) | `free-tier` | `~/.config/opencode/AGENTS.md` |
| **Cursor** | Desktop IDE | Surgical IDE inline edits & quick visual diffs | `tight-entry` (`yellow-conserve`) | `~/.cursor/rules/brain-core.mdc` (`<= 30` lines) |

## Pre-Flight Kickoff Gate
Before starting any new project or multi-step milestone, the active agent checks `ops/FLEET-STATUS.json` and `ops/BROADCAST.md`, then recommends ONE mode:
- **Mode 1 (Solo + Own Subagents):** 1–5 files, focused change.
- **Mode 2 (Dual-Agent Split):** Two separable slices (e.g., Lead + OpenCode Free Tier for boilerplate, or Lead + Codex independent review).
- **Mode 3 (Full Fleet):** Major release or full Venture Triad launch.

## Dynamic Quota-Aware Shifting (Cache-Safe)
Never switch models mid-session (it invalidates prompt cache and re-bills full context). When approaching `120k–150k` tokens or `yellow/red` quota, write a compact `HANDOFF.md` (`<= 40` lines) + ready-to-paste starter prompt targeting the next agent in `fallbackChain`.
