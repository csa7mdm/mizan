# 08 — Private-to-Public OSS & Enterprise Extraction Guide

This repository (`csa7mdm/mizan`) is the Founder's private **Superpower** instance. When extracting **Mizan OSS** (public open-source) and **Mizan Enterprise** (AAA commercial edition), follow this exact separation boundary.

## What Extracts Directly to `Mizan OSS` (Clean Public Repo)
- `README.md`, `docs/assets/`, `docs/wiki/`
- `action-center/` (`server.mjs`, `index.html`)
- `hub-mcp/` (`index.mjs`, `selftest.mjs`, `server.json`, `README.md`)
- `06-VENTURE-OS/` (`new-venture.py`, `brain-doctor.py`, `templates/`, playbooks)
- `scripts/weekly-health.py`, `scripts/export-notebooklm-pack.py`
- `05-APPLY-BRAIN.sh`, `07-VERIFY.sh`, `bootstrap.ps1`
- Sanitized example templates for `AGENTS-CORE.md`, `MODEL-REGISTRY.json`, `ops/FLEET-STATUS.json`, `ops/EXECUTION-BOARD.json`, and `active-projects.example.md`.

## What NEVER Leaves the Private Repo
- Personal `LESSONS.md` & `LESSONS-ARCHIVE.md` (replace with 5 generic starter lessons in OSS)
- Personal `active-projects.md` & `ops/DECISIONS.md`
- Runtime secrets: `ops/.ac-token`, `ops/.notify-webhook`, `07-WEEKLY-OS-HEALTH.md`, `ops/health-snapshot.json`
- Private `growth/` sales pipelines & customer leads (`SALES-PIPELINE.md`)

## AAA Enterprise Edition (`Mizan Enterprise`) Pillars
1. **Identity & Access:** OIDC / SAML SSO + RBAC (Admin, Tech Lead, Developer, Read-Only Auditor).
2. **Org-Wide Governance:** Centralized Policy-as-Code rules synced to 50–500 developer workstations with tamper-evident audit logs.
3. **FinOps & Fair Quota:** Team-level token spend caps, automatic free/local fallback policies, and executive ROI dashboards.
4. **Compliance & Deployment:** Air-gapped / On-Prem Docker & Kubernetes Helm chart, SOC 2 Type II & ISO 27001 evidence exports, and NotebookLM Enterprise / Gemini Deep Research API connectors.
