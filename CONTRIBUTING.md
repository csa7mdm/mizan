# Contributing to Mizan

We welcome clean, minimal, zero-dependency contributions!

## Core Principles
1. **Zero Bloat:** Keep `action-center/` and `hub-mcp/` strictly zero-dependency (Node.js 24 built-ins only).
2. **Token Hygiene:** Never add more than 4 tools to `hub-mcp` without strong justification, and keep rules concise.
3. **Security First:** Never weaken `Host`/`Origin` guards, Bearer auth, or `stdio`-only MCP transport.
4. **Cross-Platform:** Scripts must work cleanly on Windows 11 (PowerShell 5.1+ / UTF-8 Python) as well as macOS/Linux.

## How to contribute
1. For a bug or an idea, open an [issue](https://github.com/csa7mdm/mizan/issues) first. Report security problems privately, as [SECURITY.md](SECURITY.md) explains.
2. Fork the repository, make a small change on a branch and open a pull request to `main`.
3. CI runs the tests on Windows, Linux and macOS, plus CodeQL. All of them must pass.

## Tests
- A new feature needs an automated test in the same pull request. A bug fix needs a test that fails without the fix.
- Tests use the runner built into Node (`node --test`). Name the file `ops/<name>.test.mjs` and add it to `.github/workflows/ci.yml`.
- Code that reads input from an agent also belongs in the property tests in `fuzz/`.

## Before Opening a PR
```bash
npm test
node --check action-center/server.mjs
npm ci --prefix fuzz && npm test --prefix fuzz
python -m py_compile 06-VENTURE-OS/new-venture.py 06-VENTURE-OS/brain-doctor.py scripts/weekly-health.py scripts/export-notebooklm-pack.py
```
