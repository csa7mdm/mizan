# Mizan (`mizan-os`) — One-Pager

## Problem
Multi-agent coding workflows burn `50,000+` fixed prefix tokens per session and suffer lock collisions when agents edit overlapping files.

## Solution
`mizan-os` is a local-first, zero-dependency Node 24 SQLite FTS5 stdio MCP brain and fair-quota control plane, paired with the `264 KB` pure-Rust `mizan-dag` conflict-free scheduler.

## Verified Proof
- `94%` fixed prefix token cut (`50k -> 2.7k`); `mizan-dag` saves `94.9%` paid tokens vs single frontier and `98.8%` vs naive swarm in `2.71 ms` (`5,000` Monte Carlo trials).
- `1,142` npm downloads/week, `471` clones (`174` unique), external PR `#4`.
