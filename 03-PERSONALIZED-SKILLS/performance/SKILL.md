---
name: performance
description: Zero-token pre-execution scientific optimization protocol. Runs whenever the user says "performance" or before multi-file/multi-repo milestones to inspect fleet quotas, peer claims, and benchmarks, run Pure-Rust mizan-dag (5,000 Monte Carlo) + 0/1 Knapsack ROI ranking, and emit the zero-friction, zero-collision, lowest-token Diamond Execution Path.
---

# `performance` - Diamond Pre-Execution Optimization Protocol

Run this 5-gate zero-token protocol BEFORE writing code whenever the founder invokes `performance` or starts a major milestone.

## The 5 Deterministic Gates (0 LLM Tokens)

1. **Gate 1 - Live Radar & Benchmark Ingestion:**
   - Read `ops/FLEET-STATUS.json`, `ops/QUOTA-STATS.json`, `ops/ACTIVE-CLAIMS.json`, `ops/BROADCAST.md`, and `benchmarks/*`.
   - Check `E:\workspace\shared-components\CATALOG.md` (`Shared Library Check:` mandatory).
   - Never dispatch capped/conserve agents (`Claude Code` when weekly >= 80%, `Cursor Entry Plan`).
2. **Gate 2 - Peer Collision Exclusion & Disjoint Write Graph:**
   - Separate active peer-agent repos/files (e.g., `D:\workspace\Mizan System Health`, peer-dirty files) from our exclusive write paths.
   - Claim every track scope via `node ops/preflight-injector.mjs --claim <trackId> --agent <agentId>` before editing and `--release` on completion.
3. **Gate 3 - Pure-Rust `mizan-dag` Break-Even Honesty Gate (`5,000` Monte Carlo Runs):**
   - Run `python ops/performance-sim.py --tasks <dag.json>` (invokes `crates/mizan-dag/target/release/mizan-dag.exe`, `~2 ms`).
   - Obey the honesty verdict: if `SINGLE_AGENT_WINS`, execute serially on 1 agent instead of spawning a wasteful swarm; if `MIZAN_DAG_WINS`, execute disjoint tracks in parallel (`Wave 0 Prefix-First -> Wave 1 Disjoint Tracks -> Wave 2 Verify & Codex Audit`).
4. **Gate 4 - 0/1 Knapsack ROI & Free-Tier Waterfall Routing:**
   - Rank work packages by `ROI/hr` (UX friction drop + 30d net token savings + security + revenue impact minus launch delay).
   - Defer negative-ROI or WIP-breaking rewrites to `lab/rnd` or post-revenue waves.
   - Route non-PII mechanical/docs/extraction work to `OpenCode Free Tier (-m provider/model)`, `AGY Flash`, `Maqam OpenAI Free Pool`, or `knowledge/FREE-TIER-RESOURCES-REGISTRY.md` free APIs, reserving frontier models for architecture, security, and Codex read-only adversarial audits.
5. **Gate 5 - Closed-Loop Benchmark Logging:**
   - After execution, emit zero-PII `mizan.event.v1` rows to `benchmarks/` and verify real numbers honestly (never conflate quota offloading with 0 total tokens).

## Quick Command
```powershell
python C:\Users\csa7m\.claude\brain\ops\performance-sim.py --tasks _scratch/tasks.json --budget-hours 3.5
```
