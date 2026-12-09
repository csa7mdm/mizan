# Mobile Companion & Optional OSS Android Bridge Architecture (Phase 2)

> **License:** MIT | **Principle:** Never run a 24/7 daemon on a phone OS; keep `mizand` on bare metal (laptop, $5 VPS, or Raspberry Pi) and treat phones as thin, battery-safe Surface Protocol v1 clients.

## 1. Live Today (Zero Store Friction): `/companion` PWA
Mizan Action Center now serves a zero-dependency, installable Mobile Companion PWA at **`/companion`** (`action-center/companion.html`):
- Pairs over LAN or Tailscale using the Action Center Bearer token (QR/TOTP compatible).
- Consumes `GET /api/surface/cards?target=push` and posts `POST /api/surface/action` (`approve`, `deny`, `defer`, `ack`).
- Supports browser Web Speech voice capture for `<100`-char briefs.
- Works on both **iOS Safari** (Add to Home Screen) and **Android Chrome** today with zero App Store / Play Store review delay.

## 2. Native Store Builds (Clean Core — Zero Policy Risk)
When packaging native wrappers for Google Play and Apple App Store:
- **Android (`Mizan Companion` on Google Play):**
  - Voice, camera, push notifications, QR pairing, LAN/Tailscale sync to `mizand`.
  - Exposes typed **Android 16 `@AppFunction`** endpoints.
  - **ZERO `AccessibilityService` permissions** inside the Play Store binary.
  - **Hard Policy Guardrail:** NEVER include an in-app APK downloader or sideload prompt inside the Play Store build (violates Google Play Dynamic Code Loading / Device & Network Abuse policy).
- **iOS (`Mizan Companion` on App Store):**
  - Thin companion talking to bare-metal `mizand` over LAN/Tailscale/WireGuard.
  - Exposes **Apple App Intents & Shortcuts** triggers (`<= 30s` background budget respected).
  - Zero background daemon or audio/location keepalive hacks.

## 3. Optional Power-User Plugin: `mizan-android-bridge` (Separate OSS APK)
For developers and power users who explicitly opt into Android UI automation:
- Distributed **exclusively** as a separate, standalone MIT open-source APK via **GitHub Releases** and **F-Droid** (proven model used by Tasker AutoInput, Shizuku, and Termux:API).
- Declares `AccessibilityService` (or connects via **Shizuku / ADB wireless**) and bridges structured UI intents over signed local Binder / `127.0.0.1` WebSocket to `Mizan Companion` or `mizand`.
- One-time Android 13–16 setup (15s): `App Info -> Allow restricted settings -> Enable Mizan Bridge`.
