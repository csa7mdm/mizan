#!/usr/bin/env node
/**
 * Mizan Cross-Platform Headless Daemon Manager (`ops/daemon.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Generates and manages OS-native headless services for running Mizan 24/7
 * on laptops, desktops, $5 VPS servers, and Raspberry Pi (ARM64):
 *   - Linux:   systemd --user unit (~/.config/systemd/user/mizan-daemon.service)
 *   - macOS:   launchd LaunchAgent (~/Library/LaunchAgents/io.github.csa7mdm.mizan.plist)
 *   - Windows: Task Scheduler logon task (MizanDaemon) via schtasks.exe
 *
 * Usage:
 *   mizan daemon render    [--os linux|darwin|win32] [--port 4321] [--root <dir>] [--json]
 *   mizan daemon install   [--port 4321] [--root <dir>] [--dry-run] [--json]
 *   mizan daemon uninstall [--dry-run] [--json]
 *   mizan daemon status    [--port 4321] [--json]
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const SERVICE_ID = "io.github.csa7mdm.mizan";
const LINUX_UNIT_NAME = "mizan-daemon.service";
const WIN_TASK_NAME = "MizanDaemon";

function xmlEscape(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function systemdQuote(str) {
  return `"${String(str).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function resolveConfig(argv = []) {
  const args = [...argv];
  const sub = args[0] && !args[0].startsWith("-") ? args.shift() : "help";
  const cfg = {
    sub,
    platform: process.platform,
    port: Number(process.env.BRAIN_AC_PORT || 4321),
    brainRoot: process.env.MIZAN_BRAIN_ROOT || process.env.BRAIN_ROOT || path.join(os.homedir(), ".mizan"),
    nodePath: process.execPath,
    serverScript: path.join(REPO_ROOT, "action-center", "server.mjs"),
    dryRun: false,
    json: false,
    headless: true,
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--os" && args[i + 1]) cfg.platform = args[++i];
    else if (a === "--port" && args[i + 1]) cfg.port = Number(args[++i]);
    else if (a === "--root" && args[i + 1]) cfg.brainRoot = path.resolve(args[++i]);
    else if (a === "--node" && args[i + 1]) cfg.nodePath = args[++i];
    else if (a === "--dry-run") cfg.dryRun = true;
    else if (a === "--json") cfg.json = true;
    else if (a === "--headless") cfg.headless = true;
  }

  if (!["linux", "darwin", "win32"].includes(cfg.platform)) {
    throw new Error(`Unsupported platform '${cfg.platform}'. Expected linux, darwin, or win32.`);
  }
  if (!Number.isInteger(cfg.port) || cfg.port < 1024 || cfg.port > 65535) {
    throw new Error(`Invalid port '${cfg.port}'. Expected integer between 1024 and 65535.`);
  }
  return cfg;
}

export function renderServiceSpec(cfg) {
  const home = os.homedir();
  const logDir = path.join(cfg.brainRoot, "logs");

  if (cfg.platform === "linux") {
    const unitPath = path.join(home, ".config", "systemd", "user", LINUX_UNIT_NAME);
    const content = [
      "[Unit]",
      "Description=Mizan Local-First Headless AI Control Plane Daemon",
      "After=network-online.target",
      "Wants=network-online.target",
      "",
      "[Service]",
      "Type=simple",
      `ExecStart=${systemdQuote(cfg.nodePath)} ${systemdQuote(cfg.serverScript)}`,
      `WorkingDirectory=${systemdQuote(REPO_ROOT)}`,
      `Environment=NODE_ENV=production`,
      `Environment=MIZAN_HEADLESS=${cfg.headless ? "1" : "0"}`,
      `Environment=BRAIN_ROOT=${systemdQuote(cfg.brainRoot)}`,
      `Environment=BRAIN_AC_PORT=${cfg.port}`,
      "Restart=on-failure",
      "RestartSec=5",
      "NoNewPrivileges=true",
      "PrivateTmp=true",
      "",
      "[Install]",
      "WantedBy=default.target",
      "",
    ].join("\n");
    return {
      platform: "linux",
      manager: "systemd-user",
      serviceName: LINUX_UNIT_NAME,
      unitPath,
      content,
      installCommands: [
        ["systemctl", "--user", "daemon-reload"],
        ["systemctl", "--user", "enable", "--now", LINUX_UNIT_NAME],
      ],
      uninstallCommands: [
        ["systemctl", "--user", "disable", "--now", LINUX_UNIT_NAME],
        ["systemctl", "--user", "daemon-reload"],
      ],
    };
  }

  if (cfg.platform === "darwin") {
    const unitPath = path.join(home, "Library", "LaunchAgents", `${SERVICE_ID}.plist`);
    const content = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      "  <key>Label</key>",
      `  <string>${SERVICE_ID}</string>`,
      "  <key>ProgramArguments</key>",
      "  <array>",
      `    <string>${xmlEscape(cfg.nodePath)}</string>`,
      `    <string>${xmlEscape(cfg.serverScript)}</string>`,
      "  </array>",
      "  <key>EnvironmentVariables</key>",
      "  <dict>",
      "    <key>NODE_ENV</key>",
      "    <string>production</string>",
      "    <key>MIZAN_HEADLESS</key>",
      `    <string>${cfg.headless ? "1" : "0"}</string>`,
      "    <key>BRAIN_ROOT</key>",
      `    <string>${xmlEscape(cfg.brainRoot)}</string>`,
      "    <key>BRAIN_AC_PORT</key>",
      `    <string>${cfg.port}</string>`,
      "  </dict>",
      "  <key>RunAtLoad</key>",
      "  <true/>",
      "  <key>KeepAlive</key>",
      "  <true/>",
      "  <key>StandardOutPath</key>",
      `  <string>${xmlEscape(path.join(logDir, "daemon.out.log"))}</string>`,
      "  <key>StandardErrorPath</key>",
      `  <string>${xmlEscape(path.join(logDir, "daemon.err.log"))}</string>`,
      "</dict>",
      "</plist>",
      "",
    ].join("\n");
    return {
      platform: "darwin",
      manager: "launchd",
      serviceName: SERVICE_ID,
      unitPath,
      content,
      installCommands: [["launchctl", "load", "-w", unitPath]],
      uninstallCommands: [["launchctl", "unload", "-w", unitPath]],
    };
  }

  // win32: Task Scheduler logon task (no admin required, zero PowerShell 5.1 dependency)
  const wrapperPath = path.join(cfg.brainRoot, "mizan-daemon.cmd");
  const content = [
    "@echo off",
    "setlocal",
    "set NODE_ENV=production",
    `set MIZAN_HEADLESS=${cfg.headless ? "1" : "0"}`,
    `set BRAIN_ROOT=${cfg.brainRoot}`,
    `set BRAIN_AC_PORT=${cfg.port}`,
    `"${cfg.nodePath}" "${cfg.serverScript}"`,
    "",
  ].join("\r\n");
  return {
    platform: "win32",
    manager: "schtasks",
    serviceName: WIN_TASK_NAME,
    unitPath: wrapperPath,
    content,
    installCommands: [
      ["schtasks", "/Create", "/TN", WIN_TASK_NAME, "/TR", `cmd /c "${wrapperPath}"`, "/SC", "ONLOGON", "/F"],
      ["schtasks", "/Run", "/TN", WIN_TASK_NAME],
    ],
    uninstallCommands: [["schtasks", "/Delete", "/TN", WIN_TASK_NAME, "/F"]],
  };
}

async function checkHealth(port) {
  const url = `http://127.0.0.1:${port}/api/health`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1500);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const body = await res.text();
    return { reachable: res.ok, status: res.status, url, body: body.slice(0, 200) };
  } catch (err) {
    return { reachable: false, status: 0, url, error: err?.name === "AbortError" ? "timeout" : String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

export async function runDaemonCli(argv = process.argv.slice(2)) {
  const cfg = resolveConfig(argv);
  if (cfg.sub === "help" || cfg.sub === "--help" || cfg.sub === "-h") {
    const help = [
      "Mizan Headless Daemon Manager (Linux systemd / macOS launchd / Windows Task Scheduler)",
      "",
      "Usage:",
      "  mizan daemon render    [--os linux|darwin|win32] [--port 4321] [--root <dir>] [--json]",
      "  mizan daemon install   [--port 4321] [--root <dir>] [--dry-run] [--json]",
      "  mizan daemon uninstall [--dry-run] [--json]",
      "  mizan daemon status    [--port 4321] [--json]",
    ].join("\n");
    console.log(help);
    return 0;
  }

  const spec = renderServiceSpec(cfg);

  if (cfg.sub === "render") {
    if (cfg.json) console.log(JSON.stringify(spec, null, 2));
    else console.log(spec.content);
    return 0;
  }

  if (cfg.sub === "install") {
    if (cfg.dryRun) {
      const out = { ok: true, dryRun: true, action: "install", ...spec };
      console.log(cfg.json ? JSON.stringify(out, null, 2) : `[dry-run] Would write ${spec.unitPath} and run ${spec.installCommands.map((c) => c.join(" ")).join(" && ")}`);
      return 0;
    }
    fs.mkdirSync(path.dirname(spec.unitPath), { recursive: true });
    fs.mkdirSync(path.join(cfg.brainRoot, "logs"), { recursive: true });
    fs.writeFileSync(spec.unitPath, spec.content, "utf8");
    const cmdResults = [];
    for (const [bin, ...cArgs] of spec.installCommands) {
      const r = spawnSync(bin, cArgs, { encoding: "utf8" });
      cmdResults.push({ cmd: [bin, ...cArgs].join(" "), status: r.status ?? 1, stderr: (r.stderr || "").trim() });
    }
    const ok = cmdResults.every((r) => r.status === 0);
    const out = { ok, action: "install", manager: spec.manager, unitPath: spec.unitPath, commands: cmdResults };
    console.log(cfg.json ? JSON.stringify(out, null, 2) : `Installed ${spec.serviceName} (${spec.manager}) at ${spec.unitPath} [ok=${ok}]`);
    return ok ? 0 : 1;
  }

  if (cfg.sub === "uninstall") {
    if (cfg.dryRun) {
      const out = { ok: true, dryRun: true, action: "uninstall", manager: spec.manager, unitPath: spec.unitPath, commands: spec.uninstallCommands };
      console.log(cfg.json ? JSON.stringify(out, null, 2) : `[dry-run] Would remove ${spec.unitPath} and stop ${spec.serviceName}`);
      return 0;
    }
    const cmdResults = [];
    for (const [bin, ...cArgs] of spec.uninstallCommands) {
      const r = spawnSync(bin, cArgs, { encoding: "utf8" });
      cmdResults.push({ cmd: [bin, ...cArgs].join(" "), status: r.status ?? 1, stderr: (r.stderr || "").trim() });
    }
    if (fs.existsSync(spec.unitPath)) fs.unlinkSync(spec.unitPath);
    const out = { ok: true, action: "uninstall", manager: spec.manager, removedUnit: spec.unitPath, commands: cmdResults };
    console.log(cfg.json ? JSON.stringify(out, null, 2) : `Uninstalled ${spec.serviceName} (${spec.manager})`);
    return 0;
  }

  if (cfg.sub === "status") {
    const unitExists = fs.existsSync(spec.unitPath);
    const health = await checkHealth(cfg.port);
    const out = {
      schema: "mizan.daemon.status.v1",
      platform: cfg.platform,
      manager: spec.manager,
      serviceName: spec.serviceName,
      unitPath: spec.unitPath,
      installed: unitExists,
      health,
    };
    console.log(
      cfg.json
        ? JSON.stringify(out, null, 2)
        : `Daemon: ${spec.serviceName} (${spec.manager}) | installed=${unitExists} | healthy=${health.reachable} (${health.url})`,
    );
    return 0;
  }

  throw new Error(`Unknown daemon subcommand '${cfg.sub}'. Use render, install, uninstall, or status.`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runDaemonCli().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`[mizan daemon] ${err.message}`);
      process.exit(1);
    },
  );
}
