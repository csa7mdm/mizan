# Phase 2b Executive Design Spec: `mizan-android-bridge` (Optional Companion APK)

**Distribution:** GitHub Releases (signed APK + SHA-256 + SLSA provenance) & F-Droid (reproducible FOSS build, zero Google Play Services / zero proprietary blobs).
**Target Size:** `<= 4 MB` release APK (Kotlin + Jetpack Compose / minimal AndroidX, zero WebView bloat, zero Firebase/FCM).
**Shared Library Check:** Checked `E:\workspace\shared-components\CATALOG.md`. Reuses `qr-totp-offline` (60s single-use QR pairing + RFC 6238 TOTP contract from `brain:ops/qr-totp.mjs`), `mizan-codec` (mobile-safe RTL/LTR scannable card schema), and aligns with `mizan-lens` (Tailscale/LAN loopback transport). No existing Android bridge component exists in `CATALOG.md`; `mizan-android-bridge` will be appended as a Candidate once v0.1.0 ships.

---

## 1. Why an Optional Native APK (Beyond `/companion` PWA)?

The `/companion` PWA handles 85% of mobile use cases (approvals, fleet status, QR pairing) with zero install friction. `mizan-android-bridge` is strictly **opt-in** for power users who need native OS capabilities browsers cannot provide:

1. **Reliable Background Push Without FCM:** Persistent low-power Foreground Service (`WorkManager` + SSE/WebSocket reconnect over LAN/Tailscale) delivering native high-priority Android notifications for **Approval Gates**, **Budget Soft-Cap Alerts**, and **Completed Agent Runs**.
2. **Inline Notification Actions:** Tap **Approve** / **Reject** / **Pause Agent** directly from the Android lock screen or notification shade (zero app open required).
3. **Share-Sheet & Voice-to-Task Bridge:** Android `ACTION_SEND` share target + Quick Settings Tile to send URLs, snippets, or voice memos directly into Mizan's `DIRECTIVES.json` / task queue.
4. **Hardware Biometric Gate (Optional):** Android `BiometricPrompt` before signing irreversible destructive approvals (deploy, merge, key rotation).

---

## 2. Minimal Architecture (Zero-Bloat, F-Droid Clean)

```
[Mizan Local Daemon (:4321) over LAN / Tailscale]
      │  1. 60s QR Pairing (URL + One-Time Code -> Scoped Bearer Token + TOTP Secret)
      │  2. SSE Event Stream: GET /api/companion/events (Bearer + Heartbeat 30s)
      │  3. Signed Actions:   POST /api/companion/action (Bearer + TOTP / Nonce)
      ▼
[mizan-android-bridge APK (Kotlin, minSdk 26 / targetSdk 35)]
  ├── auth/       QrScanner (ZXing-lite, FOSS) + Android Keystore EncryptedSharedPreferences
  ├── net/        OkHttp SSE Client (Tailscale/LAN aware, exponential backoff, Doze-safe)
  ├── notify/     NotificationChannel (Approvals / Alerts / Runs) + BroadcastReceiver inline actions
  ├── share/      ShareReceiverActivity (ACTION_SEND -> POST /api/companion/inbox)
  └── ui/         3-Screen Zen RTL/LTR Compose UI (Pulse | Approvals | Pair/Settings)
```

---

## 3. Security & Privacy Invariants

1. **Zero Cloud Relay:** Direct HTTP/HTTPS over local Wi-Fi or Tailscale VPN only. Cleartext HTTP allowed strictly for RFC1918 LAN (`192.168.x.x`, `10.x.x.x`, `100.64.0.0/10` Tailscale CGNAT) via Android `network_security_config.xml`.
2. **Hardware-Backed Token Storage:** Bearer token & TOTP secret stored exclusively in Android Keystore (AES-256-GCM). Never written to logs or external storage.
3. **Replay Protection:** Every approval action includes a single-use `confirm_nonce` + 30s RFC 6238 TOTP code matching `qr-totp-offline`.
4. **F-Droid Compliance:** Zero proprietary SDKs (no GMS, no Firebase, no Crashlytics, no proprietary analytics). Reproducible Gradle build with pinned dependency hashes.

---

## 4. Phased Build Plan (v0.1.0 MVP — 3 Milestones)

| Milestone | Scope | Verification Gate |
|---|---|---|
| **M1: Scaffold & Pairing (Day 1)** | Gradle Kotlin project (`android` CLI), Keystore token store, FOSS QR pairing against `mizan` `:4321` `/companion` endpoints. | Pair emulator/device via QR -> `GET /health` returns 200. |
| **M2: SSE Foreground Service & Inline Actions (Day 2)** | Background SSE listener, 3 notification channels, Lock-screen Approve/Reject `BroadcastReceiver`, Doze reconnect test. | Trigger test decision on desktop -> tap Approve on notification -> desktop receives signed ACK `< 1s`. |
| **M3: Share Sheet, Biometric Gate & Release (Day 3)** | `ACTION_SEND` share receiver, `BiometricPrompt` toggle, GitHub Actions signed APK + SHA-256 + F-Droid metadata (`fastlane/`). | Release APK `<= 4 MB`, `fdroid lint` clean, zero non-FOSS deps. |

---

## 5. Open Founder Decision Before M1 Code Generation

- **Repo Location:** Dedicated public repo `csa7mdm/mizan-android-bridge` (clean F-Droid metadata & independent release cadence) vs. `apps/android-bridge/` inside `csa7mdm/mizan` monorepo. (Recommended: **Dedicated repo `csa7mdm/mizan-android-bridge`** for F-Droid `metadata/*.yml` simplicity and zero Node/Gradle CI coupling.)
