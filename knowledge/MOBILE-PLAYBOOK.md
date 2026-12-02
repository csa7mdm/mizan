# Mobile Development, Debugging & Device Interaction Playbook

Curated approaches for **Android (USB ADB & Wi-Fi Wireless Debugging)** and **iOS** from a **Windows 11** workstation — optimized for reliability and low token cost.

## 1. Android via USB ADB (Fastest & Most Reliable)
- **Best for:** Native APK builds, heavy installs, `logcat` capture, offline/unstable Wi-Fi, and deterministic CI-like smoke tests.
- **Core commands (PowerShell 5.1-safe):**
  - Check device: `adb devices -l`
  - Install APK: `adb install -r path\to\app.apk`
  - Capture logs without dumping into context: `adb logcat -d -t 200 > _scratch\adb-log.txt` (then read only errors + tail!).
  - Reverse local port to phone (test `localhost:4321` on phone over USB): `adb reverse tcp:4321 tcp:4321`.
- **Windows 11 exFAT Build Guard:** Always pass `-PreactNativeArchitectures=arm64-v8a` and explicitly set `JAVA_HOME` (Android Studio `jbr`), `ANDROID_HOME`, `GRADLE_USER_HOME=<local-ntfs-gradle-cache>`, and a short NTFS build dir.

## 2. Android via Wi-Fi / Wireless Debugging (Android 11+)
- **Best for:** Untethered field testing, voice/sensor testing, testing on the move.
- **Setup (one-time pair per network):**
  - Enable Developer Options -> Wireless Debugging -> Pair device with pairing code.
  - Pair: `adb pair <phone-ip>:<pair-port> <6-digit-code>`
  - Connect: `adb connect <phone-ip>:<connect-port>`
- **Known Pitfall:** The `<connect-port>` changes whenever Wi-Fi toggles or the phone sleeps; re-check the port in Wireless Debugging settings or keep Tailscale enabled for web/PWA access.

## 3. Token-Optimal Android UI Inspection
- **Structured UI tree first:** Use `android layout` (accessibility XML/JSON tree = tiny token footprint!) to inspect elements and coordinates before taking screenshots.
- **Screenshots second:** Use `android screen` ONLY to verify visual layout, RTL/Arabic rendering, or broken styling.
- **Mirroring:** Use the Android Device Hub sidecar when interactive human control + agent inspection are both needed.

## 4. iOS Workflows from Windows 11
- **PWA / Mobile Web (e.g. React/Vite PWA, Mizan Action Center):**
  - Expose local dev server via **Tailscale** (`100.x.y.z` / `*.ts.net`) or **Cloudflare Tunnel** (`cloudflared tunnel --url http://127.0.0.1:<port>`).
  - Test directly in real iPhone Safari + run Playwright WebKit mobile viewport (`iPhone 15`) locally on Windows for fast automated regression checks.
- **Native iOS Builds & Testing (No local macOS):**
  - Use cloud macOS runners (**GitHub Actions `macos-latest`**, **Expo EAS Build**, or **Codemagic**) -> distribute via **TestFlight**.
  - If a remote Mac is available on Tailscale, run `xcrun simctl` over SSH with output redirected to a log file.
- **Remote Telemetry over Screenshots:** Stream structured console/network errors from mobile web/app to local dev endpoint or Sentry so agents diagnose in 10 lines instead of 10 screenshots.
