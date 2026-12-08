# Mizan Surface Protocol v1 (`mizan.surface.v1`) — Open Adapter Specification

> **License:** MIT | **Status:** v1 Stable Contract  
> **Design Rule:** Keep the Core headless on bare metal (laptop, $5 VPS, or Raspberry Pi). Keep every UI a thin, replaceable adapter speaking one `<100`-character payload contract.

## 1. Why a `<100`-Character Surface Contract?

Modern AI workflows span terminals, mobile lock screens, earbuds, monocular smart-glasses HUDs (`600x600`), and future spatial/VR renderers. Standardizing every approval gate and status update into a single terse envelope lets **any** open-source community adapter render Mizan natively without touching `mizan-core`.

## 2. Card Schema (`mizan.surface.v1`)

```json
{
  "schema": "mizan.surface.v1",
  "id": "gate-42",
  "kind": "approval",
  "title": "Deploy PR #14",
  "summary": "PR #14 passed 3-OS CI. Merge to main?",
  "actions": ["approve", "deny", "defer"],
  "ttlSec": 300,
  "source": "mizan-core",
  "ts": "2026-12-08T19:00:00.000Z"
}
```

- `kind`: `"approval" | "alert" | "status" | "brief"`
- `summary`: Single line, `<= 100` characters (strictly validated by `ops/surface-protocol.mjs`).
- `actions`: Subset of `["approve", "deny", "defer", "open", "ack"]`.

## 3. Running Headless on Bare Metal (Linux / Raspberry Pi / macOS / Windows)

```bash
# Preview generated unit/service file (zero side effects)
npx mizan-os daemon render --os linux --port 4321

# Install native user service (systemd on Linux/RPi, launchd on macOS, schtasks on Windows)
npx mizan-os daemon install --port 4321

# Check live daemon health (JSON for CI/monitoring)
npx mizan-os daemon status --json
```

## 4. Building a Community Surface Adapter (MIT OSS)

1. Import `createSurfaceCard`, `validateSurfaceCard`, `validateSurfaceAction`, and `formatForSurface` from `ops/surface-protocol.mjs`.
2. Connect to Mizan's loopback/Tailscale HTTP + MCP endpoints (authenticated with QR/TOTP via `ops/qr-totp.mjs`).
3. Render `formatForSurface(card, "<target>")` where `<target>` is `cli`, `push`, `voice`, `hud`, or `spatial`.

### Open Community Adapter Ideas (`good first issue`)
- **Mobile Companion (Play Store / App Store):** Clean store-compliant voice/push/QR companion using Android 16 `@AppFunction` and Apple App Intents (zero `AccessibilityService` inside the store build).
- **Optional Android Power Bridge (GitHub Releases / F-Droid):** Separate opt-in OSS APK providing `AccessibilityService` / Shizuku automation over local Binder/WebSocket.
- **Terminal / Raycast / Neovim / Telegram / Discord Adapters:** Subscribe to `mizan.surface.v1` cards and post back `{ cardId, action }`.
- **Smart Glasses HUD (`600x600`) & Spatial/VR Renderers:** Consume `formatForSurface(card, "hud")` or `formatForSurface(card, "spatial")` directly.
