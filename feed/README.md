# Mizan Verified Community Knowledge Feed (Zero-Server, Ed25519 Signed)

This folder is a **zero-server, cryptographically signed knowledge feed** that any Mizan installation can subscribe to directly over Git:

```bash
node ops/feed-sync.mjs --source https://github.com/csa7mdm/mizan.git
```

## Security Guarantees
- Every file in `feed/lessons/*.json` passed the hardcoded fail-closed 7-stage Privacy Distiller (`ops/distill-lesson.mjs`): **16 KB cap, zero `--force` flags, compiled secret regexes + Shannon entropy scanner, OS/WSL path & username stripping, and prompt-injection blocking**.
- Every file is signed with **Ed25519** (`node:crypto`) and verified on the subscriber's machine by `ops/feed-sync.mjs` before anything is written to `knowledge/community/` and indexed by `hub-mcp`.
- Public maintainer key fingerprints are listed in `feed/TRUSTED-KEYS.json` (private keys are strictly gitignored in `ops/.mizan-ed25519*`).
