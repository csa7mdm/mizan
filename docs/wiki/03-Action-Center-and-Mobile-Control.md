# 03 — Action Center & Hardened Mobile Control

The **Mizan Action Center** (`action-center/server.mjs` + `index.html`) is a zero-dependency Node 24 local web control plane that works seamlessly across both Desktop Apps and CLI agents because all state lives in `ops/*.json` and `ops/BROADCAST.md`.

## Starting Locally
```powershell
node "$env:USERPROFILE\.claude\brain\action-center\server.mjs"
```
On first run, a random 48-char hex Bearer token is generated and saved to `ops/.ac-token` (gitignored, mode `0600`). Open the printed local unlock URL once; the browser stores the token in `localStorage` and immediately strips `?token=` from the URL bar.

## Key Capabilities
- **Fleet-Wide Broadcast (`ops/BROADCAST.md`):** Send one Normal or Urgent directive to all 5 agents simultaneously, with 1-click Copy for mid-turn Desktop App chats.
- **Hierarchical Projects &rarr; Active Agents Tree:** Inspect every tracked project, `HANDOFF.md` age, active agent sessions, and trigger `Intervene`, `Shift Model`, or `Pause` directly.
- **1-Click Quota Control (`ops/FLEET-STATUS.json`):** Flip any agent between `Green`, `Yellow-Conserve`, and `Red-Exhausted` so all agents respect limits immediately.
- **Decision Queue (`ops/DECISION-QUEUE.json` &rarr; `ops/DECISIONS.md`):** Approve blocking architectural choices with one tap.
- **0-Token CLI Triggers:** Run `Verify`, `Doctor`, `Weekly Audit`, and `Sync Dry-Run` from the top toolbar.

## Secure Mobile Access (Tailscale + Push-Only Alerts)
1. Install **Tailscale** on your PC and phone (WireGuard E2EE, zero public ports).
2. Start Action Center in Tailscale mode:
   ```powershell
   $env:BRAIN_AC_TAILSCALE = "1"
   node "$env:USERPROFILE\.claude\brain\action-center\server.mjs"
   ```
3. Open `http://<your-tailscale-ip>:4321` on your phone and unlock with your token from `ops/.ac-token`.
4. *(Optional)* Click **Security & Mobile** and add a private `https://ntfy.sh/<private-topic>` webhook to receive push alerts containing **only** Decision ID and title (zero code or secrets ever leave your machine).
