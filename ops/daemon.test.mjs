import assert from "node:assert/strict";
import test from "node:test";
import { renderServiceSpec, resolveConfig } from "./daemon.mjs";

test("renders hardened Linux systemd --user unit for Raspberry Pi and VPS", () => {
  const cfg = resolveConfig(["render", "--os", "linux", "--port", "4321", "--root", "/srv/mizan"]);
  const spec = renderServiceSpec(cfg);
  assert.equal(spec.manager, "systemd-user");
  assert.match(spec.content, /MIZAN_HEADLESS=1/);
  assert.match(spec.content, /BRAIN_AC_PORT=4321/);
  assert.match(spec.content, /NoNewPrivileges=true/);
  assert.match(spec.content, /PrivateTmp=true/);
  assert.match(spec.content, /Restart=on-failure/);
});

test("renders macOS launchd LaunchAgent plist", () => {
  const cfg = resolveConfig(["render", "--os", "darwin", "--port", "4444", "--root", "/tmp/mizan-mac"]);
  const spec = renderServiceSpec(cfg);
  assert.equal(spec.manager, "launchd");
  assert.match(spec.content, /<string>io\.github\.csa7mdm\.mizan<\/string>/);
  assert.match(spec.content, /<key>KeepAlive<\/key>/);
  assert.match(spec.content, /<string>4444<\/string>/);
});

test("renders Windows schtasks wrapper without PowerShell 5.1 dependency", () => {
  const cfg = resolveConfig(["render", "--os", "win32", "--port", "4321", "--root", "C:/mizan-test"]);
  const spec = renderServiceSpec(cfg);
  assert.equal(spec.manager, "schtasks");
  assert.match(spec.content, /set MIZAN_HEADLESS=1/);
  assert.doesNotMatch(spec.content, /powershell/i);
  assert.equal(spec.installCommands[0][0], "schtasks");
});

test("fails closed on invalid platform or port", () => {
  assert.throws(() => resolveConfig(["render", "--os", "freebsd"]), /Unsupported platform/);
  assert.throws(() => resolveConfig(["render", "--port", "80"]), /Invalid port/);
  assert.throws(() => resolveConfig(["render", "--port", "99999"]), /Invalid port/);
});
