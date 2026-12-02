# Contributing to Mizan

We welcome clean, minimal, zero-dependency contributions!

## Core Principles
1. **Zero Bloat:** Keep `action-center/` and `hub-mcp/` strictly zero-dependency (Node.js 24 built-ins only).
2. **Token Hygiene:** Never add more than 4 tools to `hub-mcp` without strong justification, and keep rules concise.
3. **Security First:** Never weaken `Host`/`Origin` guards, Bearer auth, or `stdio`-only MCP transport.
4. **Cross-Platform:** Scripts must work cleanly on Windows 11 (PowerShell 5.1+ / UTF-8 Python) as well as macOS/Linux.

## Before Opening a PR
```bash
node hub-mcp/selftest.mjs
node --check action-center/server.mjs
python -m py_compile 06-VENTURE-OS/new-venture.py 06-VENTURE-OS/brain-doctor.py scripts/weekly-health.py scripts/export-notebooklm-pack.py
```
