# Mizan APRS v1.0 — Enterprise Agent Persona & Registry Standard

**Status:** `v1.0.0-draft` | **Aligned With:** AGNTCY OASF, A2A `AgentCard`, MCP, NIST NCCoE AI Agent Identity  
**Design Goal:** Stay 100% interoperable with 2026 enterprise agent standards while leapfrogging them on **Zero-Idle Token Economics**, **Deterministic Pre-Execution Locks**, and **Cryptographic Tamper-Evident Pinning**.

---

## 1. Why Existing Standards Are Necessary — And Where APRS v1.0 Raises the Bar

| Layer | 2026 Industry Standard | What It Solves | What It Misses (Mizan APRS v1.0 Leapfrog) |
| :--- | :--- | :--- | :--- |
| **Discovery & Taxonomy** | AGNTCY **OASF** | Uniform domain/skill metadata | Still assumes always-on agent deployments |
| **Inter-Agent Handoff** | **A2A `AgentCard`** (`/.well-known/agent-card.json`) | Remote agent discovery & skills | No deterministic shared-resource collision lock |
| **Tool Access** | **MCP** | Standardized tool/resource calls | No built-in token-budget cap or scale-up governor |
| **Enterprise Security** | **NIST NCCoE / NHI** | Decouples prompt from cryptographic identity | Heavy cloud IdP setup; lacks local-first zero-dep SHA-256 manifest pinning |

---

## 2. Core Normative Principles (APRS v1.0)

1. **Prompt != Identity (NIST Alignment):** A persona's voice/prompt is untrusted creative guidance; authority lives strictly in `governance` (`owner`, `riskTier`, `blastRadius`, `allowedTools`, `maxTokenBudgetPerRun`, `humanApprovalRequired`, `killSwitch`).
2. **Zero-Idle-Cost Execution (`idleCostTokens: 0`):** Every persona defaults to `mode: "stateless-on-demand"`. Promotion to a dedicated worker is governed empirically by `scaleTrigger` (e.g., `> 15 tasks/day`).
3. **Deterministic Locks Before LLM Wakeup:** Shared resources (social accounts, git branches, DB migrations, deploy windows) are guarded by `< 2ms` fail-closed code (`EXIT 2`) before any model tokens are spent.
4. **Tamper-Evident SHA-256 Contract Pinning:** Every registry entry carries a canonical `sha256` digest over `{ id, domain, pillar, guards, allowedTools, governance }`. `mizan persona verify-registry` fails closed (`EXIT 2`) on any drift or unauthorized tool escalation.
5. **Strict 2-Layer Privacy Cascade:**
   - `core-template`: Zero-PII public OSS personas shipped in `npx mizan-os`.
   - `instance`: Private org/user personas & account channels stored strictly in local `ops/personas/`.
6. **1-Command Standard Interoperability:** Any APRS v1.0 persona exports cleanly to an **A2A v1.0 `AgentCard`** (`mizan persona export-a2a <id>`).

---

## 3. CLI Reference (`mizan persona`)

```bash
mizan persona list
mizan persona sync-registry
mizan persona verify-registry
mizan persona find --domain media-studio
mizan persona export-a2a video-audio-producer
mizan persona check-slot --platform linkedin --at 2026-12-15T19:00:00Z --project app
mizan persona audit-calendar
mizan persona scale-check
```
