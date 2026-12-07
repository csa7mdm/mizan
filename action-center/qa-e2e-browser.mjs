#!/usr/bin/env node
/**
 * Mizan Action Center - Comprehensive Real-Browser E2E, RTL, WCAG 2.2 AA,
 * Pairing/TOTP Security, and DOM Integrity QA Suite.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadSecurityFlags, saveSecurityFlags, totpCode } from "../ops/qr-totp.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_OPS_DIR = path.resolve(__dirname, "..", "ops");
const EM_DASH = String.fromCharCode(0x2014);

/**
 * Resolve playwright-core dynamically from approved host locations.
 */
function resolvePlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [
    process.env.MIZAN_PLAYWRIGHT_PATH,
    path.join(__dirname, "node_modules", "playwright-core", "index.js"),
    path.join(__dirname, "..", "node_modules", "playwright-core", "index.js"),
    "E:\\Brain\\personal\\safy-platform\\node_modules\\playwright-core\\index.js",
    "E:\\workspace\\shared-components\\scripts\\card-render\\node_modules\\playwright-core\\index.js",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      const resolved = path.resolve(candidate);
      if (fs.existsSync(resolved)) {
        const mod = require(resolved);
        if (mod && mod.chromium) {
          return { playwright: mod, resolvedPath: resolved };
        }
      }
    } catch {}
  }

  const fallbackPath = require.resolve("playwright-core");
  const mod = require(fallbackPath);
  return { playwright: mod, resolvedPath: fallbackPath };
}

/**
 * Launch Microsoft Edge headless with fallback to bundled Chromium.
 */
async function launchBrowser(chromium) {
  try {
    const browser = await chromium.launch({ channel: "msedge", headless: true });
    return { browser, channel: "msedge" };
  } catch {
    const browser = await chromium.launch({ headless: true });
    return { browser, channel: "chromium" };
  }
}

/**
 * Attach console, pageerror, and HTTP >=400 monitors to a Playwright Page.
 */
function attachMonitors(page, tracker, contextLabel) {
  page.on("pageerror", (err) => {
    const entry = { phase: tracker.phase, context: contextLabel, message: String(err?.message || err) };
    if (tracker.phase === "pre-unlock") tracker.preUnlockPageErrors.push(entry);
    else tracker.postUnlockPageErrors.push(entry);
  });

  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (tracker.phase === "pre-unlock" && /401\s*\(Unauthorized\)/i.test(text)) return;
    if (tracker.allowTotpChallenge && /401\s*\(Unauthorized\)/i.test(text)) return;
    const entry = { phase: tracker.phase, context: contextLabel, text };
    if (tracker.phase === "pre-unlock") tracker.preUnlockConsoleErrors.push(entry);
    else tracker.postUnlockConsoleErrors.push(entry);
  });

  page.on("response", (res) => {
    const status = res.status();
    if (status < 400) return;
    let pathname = "";
    try {
      pathname = new URL(res.url()).pathname;
    } catch {
      pathname = res.url();
    }
    if (tracker.phase === "pre-unlock" && status === 401 && (pathname === "/api/state" || pathname === "/api/runs/stream")) {
      return;
    }
    if (tracker.allowTotpChallenge && status === 401 && pathname === "/api/auth/pair") {
      return;
    }
    const entry = { phase: tracker.phase, context: contextLabel, status, url: res.url(), pathname };
    if (tracker.phase === "pre-unlock") tracker.preUnlockHttpErrors.push(entry);
    else tracker.postUnlockHttpErrors.push(entry);
  });
}

async function setSettingsMenu(page, wantOpen) {
  const isOpen = await page.evaluate(() => Boolean(document.querySelector("details.m-settings")?.open));
  if (isOpen !== wantOpen) {
    await page.locator("details.m-settings > summary").click();
  }
}

async function ensureOtherProjectsOpen(page) {
  const isOpen = await page.evaluate(() => Boolean(document.getElementById("otherProjectsWrap")?.open));
  if (!isOpen) {
    await page.locator("#otherProjectsSummary").click();
  }
}

async function checkHorizontalOverflow(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const scrollWidth = doc.scrollWidth;
    const clientWidth = doc.clientWidth;
    const offenders = [];
    if (scrollWidth > clientWidth + 2) {
      for (const el of document.querySelectorAll("body *")) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rect.right > clientWidth + 2 || rect.left < -2) {
          offenders.push({
            tag: el.tagName.toLowerCase(),
            id: el.id || "",
            cls: typeof el.className === "string" ? el.className.slice(0, 40) : "",
            left: Math.round(rect.left),
            right: Math.round(rect.right),
          });
          if (offenders.length >= 6) break;
        }
      }
    }
    return { scrollWidth, clientWidth, overflowPx: Math.max(0, scrollWidth - clientWidth), offenders };
  });
}

/**
 * Audit live DOM for duplicate IDs, stray JS tokens, double-escaped HTML,
 * em-dashes, WCAG 2.2 AA accessible names/labels, and image integrity.
 */
async function auditDomView(page, viewLabel) {
  return page.evaluate(({ viewLabel: label, emDash }) => {
    const isVisible = (el) => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return false;
      if (el.closest("dialog:not([open])")) return false;
      const det = el.closest("details:not([open])");
      if (det && !el.closest("summary")) return false;
      return el.getClientRects().length > 0;
    };

    const idCounts = new Map();
    for (const el of document.querySelectorAll("[id]")) {
      idCounts.set(el.id, (idCounts.get(el.id) || 0) + 1);
    }
    const duplicateIds = Array.from(idCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([id, count]) => ({ id, count }));

    const strayTextMatches = [];
    const entityMatches = [];
    const emDashMatches = [];
    const strayRe = /\b(?:undefined|NaN|null)\b|\[object Object\]/;
    const entityRe = /&(?:amp|lt|gt|quot);/;

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent) continue;
      if (parent.closest("script, style, template, textarea")) continue;
      if (!isVisible(parent)) continue;
      const txt = node.nodeValue || "";
      if (!txt.trim()) continue;
      if (strayRe.test(txt) && strayTextMatches.length < 10) {
        strayTextMatches.push({ tag: parent.tagName.toLowerCase(), id: parent.id || "", sample: txt.trim().slice(0, 80) });
      }
      if (entityRe.test(txt) && entityMatches.length < 10) {
        entityMatches.push({ tag: parent.tagName.toLowerCase(), id: parent.id || "", sample: txt.trim().slice(0, 80) });
      }
      if (txt.includes(emDash) && emDashMatches.length < 10) {
        emDashMatches.push({ tag: parent.tagName.toLowerCase(), id: parent.id || "", sample: txt.trim().slice(0, 80) });
      }
    }

    const unnamedButtons = [];
    for (const btn of document.querySelectorAll("button")) {
      if (!isVisible(btn)) continue;
      const name = (btn.textContent || "").trim() || (btn.getAttribute("aria-label") || "").trim() || (btn.getAttribute("title") || "").trim();
      if (!name) {
        unnamedButtons.push({ id: btn.id || "", cls: String(btn.className || "").slice(0, 40) });
      }
    }

    const unlabeledControls = [];
    for (const ctrl of document.querySelectorAll("input, textarea, select")) {
      if (!isVisible(ctrl)) continue;
      if (ctrl.type === "hidden") continue;
      const hasAttr =
        Boolean((ctrl.getAttribute("placeholder") || "").trim()) ||
        Boolean((ctrl.getAttribute("aria-label") || "").trim()) ||
        Boolean((ctrl.getAttribute("aria-labelledby") || "").trim());
      const hasWrappingLabel = Boolean(ctrl.closest("label"));
      const hasForLabel = ctrl.id ? Boolean(document.querySelector(`label[for="${CSS.escape(ctrl.id)}"]`)) : false;
      if (!hasAttr && !hasWrappingLabel && !hasForLabel) {
        unlabeledControls.push({
          tag: ctrl.tagName.toLowerCase(),
          id: ctrl.id || "",
          outer: ctrl.outerHTML.slice(0, 90),
        });
      }
    }

    const brokenImages = [];
    for (const img of document.querySelectorAll("img")) {
      if (!isVisible(img)) continue;
      const alt = (img.getAttribute("alt") || "").trim();
      if (!alt || img.naturalWidth === 0) {
        brokenImages.push({ src: img.getAttribute("src") || "", alt, naturalWidth: img.naturalWidth });
      }
    }

    return {
      view: label,
      duplicateIds,
      strayTextMatches,
      entityMatches,
      emDashMatches,
      unnamedButtons,
      unlabeledControls,
      brokenImages,
    };
  }, { viewLabel, emDash: EM_DASH });
}

/**
 * Execute the full Mizan Action Center browser E2E, RTL, WCAG 2.2 AA, and security QA suite.
 */
export async function runBrowserE2E({ baseUrl, token, opsDir = DEFAULT_OPS_DIR }) {
  const startedAt = Date.now();
  const rootUrl = String(baseUrl || "http://127.0.0.1:4321").replace(/\/+$/, "");
  const checks = [];
  const defects = [];
  const metrics = {};

  const addCheck = (id, ok, detail) => {
    checks.push({ id, ok: Boolean(ok), detail: String(detail || "") });
  };
  const addDefect = (severity, area, detail) => {
    defects.push({ severity, area, detail: String(detail || "") });
  };

  let resolvedPw;
  try {
    resolvedPw = resolvePlaywright();
    metrics.playwrightPath = resolvedPw.resolvedPath;
  } catch (err) {
    addCheck("playwright-resolve", false, `Failed to resolve playwright-core: ${err.message}`);
    addDefect("critical", "setup", err.message);
    return {
      ok: false,
      passed: 0,
      failed: checks.length,
      durationMs: Date.now() - startedAt,
      metrics,
      checks,
      defects,
    };
  }

  let browser;
  let initialSecFlags = null;
  let flagsModified = false;

  const tracker = {
    phase: "pre-unlock",
    allowTotpChallenge: false,
    preUnlockPageErrors: [],
    preUnlockConsoleErrors: [],
    preUnlockHttpErrors: [],
    postUnlockPageErrors: [],
    postUnlockConsoleErrors: [],
    postUnlockHttpErrors: [],
  };

  try {
    initialSecFlags = loadSecurityFlags(opsDir);
    const launched = await launchBrowser(resolvedPw.playwright.chromium);
    browser = launched.browser;
    metrics.browserChannel = launched.channel;

    const ctx1 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx1.newPage();
    attachMonitors(page, tracker, "primary");

    // -------------------------------------------------------------------------
    // 1. Unauthenticated Gate & No-Hang Check
    // -------------------------------------------------------------------------
    try {
      await page.goto(rootUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
      await page.waitForSelector("#authModal.open", { timeout: 8000 });
      addCheck("unauth-modal-opens", true, "#authModal opened with .open on unauthenticated load");

      let pollRequestsWhileLocked = 0;
      const pollListener = (req) => {
        try {
          const p = new URL(req.url()).pathname;
          if (p === "/api/state" || p === "/api/missions/logs") pollRequestsWhileLocked++;
        } catch {}
      };
      await page.waitForTimeout(300);
      page.on("request", pollListener);
      await page.waitForTimeout(4300);
      page.off("request", pollListener);

      const modalStillOpen = await page.locator("#authModal.open").count();
      const noPrePageErrors = tracker.preUnlockPageErrors.length === 0;
      addCheck(
        "unauth-no-hang-and-poll-paused",
        modalStillOpen === 1 && pollRequestsWhileLocked === 0 && noPrePageErrors,
        `modalOpen=${modalStillOpen}, pollReqDuring4.3s=${pollRequestsWhileLocked}, pageErrors=${tracker.preUnlockPageErrors.length}`
      );
      if (!noPrePageErrors) {
        addDefect("high", "unauth", `Uncaught pageerror before unlock: ${JSON.stringify(tracker.preUnlockPageErrors)}`);
      }
      if (pollRequestsWhileLocked > 0) {
        addDefect("medium", "polling", `Detected ${pollRequestsWhileLocked} poll requests while #authModal was open`);
      }
    } catch (err) {
      addCheck("unauth-gate", false, err.message);
      addDefect("critical", "unauth", err.message);
    }

    // -------------------------------------------------------------------------
    // 2. Token Unlock + Client Navigation Timing SLO + Error Capture
    // -------------------------------------------------------------------------
    tracker.phase = "post-unlock";
    try {
      const unlockStart = Date.now();
      await page.locator("#tokenInput").fill(String(token || ""));
      await page.locator('#authModal button:has-text("Unlock with Token")').click();
      await page.waitForFunction(
        () => (document.getElementById("metaLine")?.textContent || "").includes("Live |"),
        null,
        { timeout: 10000 }
      );
      const unlockToLiveMs = Date.now() - unlockStart;
      metrics.unlockToLiveMs = unlockToLiveMs;

      const navTiming = await page.evaluate(() => {
        const nav = performance.getEntriesByType("navigation")[0];
        if (!nav) return null;
        return {
          domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd - nav.startTime),
          fullyLoadedMs: Math.round((nav.loadEventEnd || performance.now()) - nav.startTime),
          loadEventEnd: Math.round(nav.loadEventEnd),
        };
      });
      metrics.navTiming = navTiming;

      const sloOk = Boolean(
        navTiming &&
          navTiming.loadEventEnd > 0 &&
          navTiming.domContentLoadedMs < 2000 &&
          navTiming.fullyLoadedMs < 2000
      );
      addCheck(
        "token-unlock-and-nav-slo",
        sloOk,
        `domContentLoaded=${navTiming?.domContentLoadedMs}ms, fullyLoaded=${navTiming?.fullyLoadedMs}ms, unlockToLive=${unlockToLiveMs}ms`
      );
      if (!sloOk) {
        addDefect("medium", "performance", `Navigation timing SLO exceeded or incomplete: ${JSON.stringify(navTiming)}`);
      }
    } catch (err) {
      addCheck("token-unlock-and-nav-slo", false, err.message);
      addDefect("critical", "auth", err.message);
    }

    // -------------------------------------------------------------------------
    // 3. All 3 Modes + Layout Plugins (Desktop 1440x900)
    // -------------------------------------------------------------------------
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForFunction(
        () => Boolean(window.MizanLayouts?.aperture && window.MizanLayouts?.["zen-ma"] && window.MizanLayouts?.atc),
        null,
        { timeout: 10000 }
      );

      // Operate + Zen Ma
      await page.locator("#modeOperate").click();
      await ensureOtherProjectsOpen(page);
      await setSettingsMenu(page, true);
      await page.locator("#layoutSelect").selectOption("zen-ma");
      await setSettingsMenu(page, false);

      const missionVisible = await page.locator("#missionWrap").isVisible();
      const summaryVisible = await page.locator("#otherProjectsSummary").isVisible();
      const zenHtml = await page.locator("#appMount").innerHTML();
      const zenOk = missionVisible && summaryVisible && zenHtml.length > 500;
      addCheck(
        "operate-zen-ma",
        zenOk,
        `missionVisible=${missionVisible}, summaryVisible=${summaryVisible}, zenLen=${zenHtml.length}`
      );

      // Switch to aperture and atc (layoutSelect auto-closes Settings menu on change)
      await setSettingsMenu(page, true);
      await page.locator("#layoutSelect").selectOption("aperture");
      const apertureHtml = await page.locator("#appMount").innerHTML();

      await setSettingsMenu(page, true);
      await page.locator("#layoutSelect").selectOption("atc");
      const atcHtml = await page.locator("#appMount").innerHTML();

      await setSettingsMenu(page, true);
      await page.locator("#layoutSelect").selectOption("zen-ma");
      await setSettingsMenu(page, false);

      const pluginsDistinct =
        apertureHtml.length > 500 &&
        atcHtml.length > 300 &&
        apertureHtml !== zenHtml &&
        atcHtml !== zenHtml &&
        atcHtml !== apertureHtml;
      addCheck(
        "layout-plugins-switch",
        pluginsDistinct,
        `zen=${zenHtml.length}B, aperture=${apertureHtml.length}B, atc=${atcHtml.length}B`
      );
      if (!pluginsDistinct) {
        addDefect("high", "layout-plugins", "Layout plugins did not produce distinct non-empty renders");
      }

      // Arena (Models)
      await page.locator("#modeArena").click();
      const arenaChecks = await page.evaluate(() => {
        const mw = document.getElementById("missionWrap");
        const op = document.getElementById("otherProjectsWrap");
        const mount = document.getElementById("appMount");
        return {
          missionHidden: mw ? getComputedStyle(mw).display === "none" : false,
          otherOpen: Boolean(op?.open),
          hasHeading: (mount?.textContent || "").includes("Interactive Multi-Model Space"),
          pillCount: mount ? mount.querySelectorAll(".model-pill").length : 0,
        };
      });
      const arenaOk = arenaChecks.missionHidden && arenaChecks.otherOpen && arenaChecks.hasHeading && arenaChecks.pillCount > 0;
      addCheck("mode-arena", arenaOk, JSON.stringify(arenaChecks));
      if (!arenaOk) addDefect("high", "mode-arena", `Arena assertions failed: ${JSON.stringify(arenaChecks)}`);

      // Fleet & Ops
      await page.locator("#modeOps").click();
      await page.waitForFunction(
        () => (document.getElementById("appMount")?.textContent || "").includes("Per-Agent MCPs"),
        null,
        { timeout: 6000 }
      ).catch(() => {});
      const opsChecks = await page.evaluate(() => {
        const mw = document.getElementById("missionWrap");
        const txt = document.getElementById("appMount")?.textContent || "";
        const quotaCards = document.querySelectorAll("#appMount .ops-grid .card").length;
        return {
          missionHidden: mw ? getComputedStyle(mw).display === "none" : false,
          hasBroadcast: txt.includes("BROADCAST ALL 5 AGENTS"),
          quotaCards,
          hasDecisions: txt.includes("Pending Decisions"),
          hasSwitchboard: txt.includes("Zen Ma Switchboard"),
        };
      });
      const opsOk =
        opsChecks.missionHidden &&
        opsChecks.hasBroadcast &&
        opsChecks.quotaCards > 0 &&
        opsChecks.hasDecisions &&
        opsChecks.hasSwitchboard;
      addCheck("mode-fleet-ops", opsOk, JSON.stringify(opsChecks));
      if (!opsOk) addDefect("high", "mode-ops", `Fleet & Ops assertions failed: ${JSON.stringify(opsChecks)}`);
    } catch (err) {
      addCheck("modes-and-plugins", false, err.message);
      addDefect("high", "modes-and-plugins", err.message);
    }

    // -------------------------------------------------------------------------
    // 4. Bilingual EN / Egyptian Arabic RTL + Mobile 375x812 Overflow Check
    // -------------------------------------------------------------------------
    try {
      await page.locator("#modeOperate").click();
      await page.locator("#langBtn").click();

      const rtlResults = [];
      for (const btnId of ["#modeOperate", "#modeArena", "#modeOps"]) {
        await page.locator(btnId).click();
        if (btnId === "#modeOperate") await ensureOtherProjectsOpen(page);
        const snap = await page.evaluate(() => ({
          dir: document.documentElement.dir,
          lang: document.documentElement.lang,
          opText: document.getElementById("modeOperate")?.textContent?.trim() || "",
          arText: document.getElementById("modeArena")?.textContent?.trim() || "",
          opsText: document.getElementById("modeOps")?.textContent?.trim() || "",
        }));
        const hasArabic = (s) => /[\u0600-\u06FF]/.test(s);
        rtlResults.push({
          btnId,
          ok: snap.dir === "rtl" && snap.lang === "ar" && hasArabic(snap.opText) && hasArabic(snap.arText) && hasArabic(snap.opsText),
          snap,
        });
      }
      const rtlOk = rtlResults.every((r) => r.ok);
      addCheck("bilingual-rtl-arabic-labels", rtlOk, JSON.stringify(rtlResults.map((r) => ({ mode: r.btnId, ok: r.ok }))));
      if (!rtlOk) addDefect("high", "rtl-i18n", `RTL Arabic label check failed: ${JSON.stringify(rtlResults)}`);

      // Mobile 375x812 overflow in BOTH RTL (AR) and LTR (EN) across all 3 modes
      await page.setViewportSize({ width: 375, height: 812 });
      const overflowReport = [];

      // Currently in AR (rtl)
      for (const mode of ["operate", "arena", "ops"]) {
        await page.locator(mode === "operate" ? "#modeOperate" : mode === "arena" ? "#modeArena" : "#modeOps").click();
        if (mode === "operate") await ensureOtherProjectsOpen(page);
        await page.waitForTimeout(80);
        const ov = await checkHorizontalOverflow(page);
        overflowReport.push({ lang: "ar", dir: "rtl", mode, ...ov });
        if (ov.overflowPx > 2) {
          addDefect("medium", "mobile-overflow", `375x812 rtl ${mode} overflow ${ov.overflowPx}px: ${JSON.stringify(ov.offenders)}`);
        }
      }

      // Switch to EN (ltr)
      await page.locator("#langBtn").click();
      for (const mode of ["operate", "arena", "ops"]) {
        await page.locator(mode === "operate" ? "#modeOperate" : mode === "arena" ? "#modeArena" : "#modeOps").click();
        if (mode === "operate") await ensureOtherProjectsOpen(page);
        await page.waitForTimeout(80);
        const ov = await checkHorizontalOverflow(page);
        overflowReport.push({ lang: "en", dir: "ltr", mode, ...ov });
        if (ov.overflowPx > 2) {
          addDefect("medium", "mobile-overflow", `375x812 ltr ${mode} overflow ${ov.overflowPx}px: ${JSON.stringify(ov.offenders)}`);
        }
      }

      const mobileZeroOverflow = overflowReport.every((r) => r.scrollWidth <= r.clientWidth + 2);
      metrics.mobileOverflow = overflowReport;
      addCheck(
        "mobile-375x812-zero-overflow",
        mobileZeroOverflow,
        overflowReport.map((r) => `${r.lang}/${r.mode}:${r.scrollWidth}/${r.clientWidth}`).join(", ")
      );

      // Restore 1440x900 EN Operate
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.locator("#modeOperate").click();
    } catch (err) {
      addCheck("rtl-and-mobile-overflow", false, err.message);
      addDefect("high", "rtl-and-mobile", err.message);
      await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
    }

    // -------------------------------------------------------------------------
    // 5. All Modals + Live 60s QR Pairing + Offline RFC 6238 TOTP 2FA E2E
    // -------------------------------------------------------------------------
    try {
      // Setup Wizard Modal
      await setSettingsMenu(page, true);
      await page.locator("#btnSetupTop").click();
      await page.waitForSelector("#setupModal.open", { timeout: 5000 });
      await page.waitForFunction(
        () => {
          const t = document.getElementById("setupStatusBar")?.textContent || "";
          return t.length > 0 && !t.includes("Loading") && !t.includes("Checking projects");
        },
        null,
        { timeout: 8000 }
      );
      const setupBarText = await page.locator("#setupStatusBar").textContent();
      await page.locator('#setupModal button:has-text("Done")').click();
      addCheck("modal-setup-wizard", true, `statusBar="${(setupBarText || "").trim()}"`);

      // Launch Worker Modal
      await setSettingsMenu(page, true);
      await page.locator("#btnLaunchTop").click();
      await page.waitForSelector("#missionModal.open", { timeout: 5000 });
      const projOptCount = await page.locator("#mProject option").count();
      await page.locator('#missionModal button:has-text("Cancel")').click();
      addCheck("modal-launch-worker", projOptCount > 0, `projectOptions=${projOptCount}`);

      // Security & Mobile Modal + Live 60s QR Pairing
      await setSettingsMenu(page, true);
      await page.locator("#btnSecTop").click();
      await page.waitForSelector("#securityModal.open", { timeout: 5000 });
      await page.waitForSelector("#qrPairSvg svg", { timeout: 8000 });
      const qrBoxVisible = await page.locator("#qrPairBox").isVisible();
      const qrSvgCount = await page.locator("#qrPairSvg svg").count();
      const pairUrl = await page.locator("#qrPairMeta a").getAttribute("href");
      const pairHrefOk = Boolean(pairUrl && /#pair=[A-Za-z0-9_-]{8,64}/.test(pairUrl) && !pairUrl.includes(token));
      addCheck(
        "security-modal-qr-render",
        qrBoxVisible && qrSvgCount === 1 && pairHrefOk,
        `qrVisible=${qrBoxVisible}, svgCount=${qrSvgCount}, hasPairHash=${pairHrefOk}`
      );

      // Second fresh BrowserContext at pairUrl (zero-typing pairing)
      if (pairHrefOk) {
        const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page2 = await ctx2.newPage();
        attachMonitors(page2, tracker, "pair-ctx2");
        try {
          await page2.goto(pairUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
          await page2.waitForFunction(
            () => (document.getElementById("metaLine")?.textContent || "").includes("Live |"),
            null,
            { timeout: 10000 }
          );
          const pairSnap = await page2.evaluate(() => ({
            hash: location.hash,
            storedToken: localStorage.getItem("mizan_ac_token") || "",
            meta: document.getElementById("metaLine")?.textContent || "",
          }));
          const pairedOk = pairSnap.hash === "" && pairSnap.storedToken === token && pairSnap.meta.includes("Live |");
          addCheck("qr-pair-fresh-context", pairedOk, `hashWiped=${pairSnap.hash === ""}, tokenSet=${pairSnap.storedToken === token}`);
          if (!pairedOk) addDefect("critical", "qr-pair", `Fresh-context QR pairing failed: ${JSON.stringify(pairSnap)}`);
        } finally {
          await ctx2.close();
        }
      } else {
        addCheck("qr-pair-fresh-context", false, "Skipped due to invalid pairUrl");
      }

      // Offline RFC 6238 TOTP 2FA setup + verify
      await page.locator('#securityModal button:has-text("Setup Authenticator QR")').click();
      await page.waitForSelector("#totpQrSvg svg", { timeout: 8000 });
      const totpSvgCount = await page.locator("#totpQrSvg svg").count();
      const totpSecretPath = path.join(opsDir, ".totp-secret");
      const secret = fs.readFileSync(totpSecretPath, "utf8").trim();
      const code1 = totpCode(secret);
      await page.locator("#totpTestCode").fill(code1);
      await page.locator('#securityModal button:has-text("Verify")').click();
      await page.waitForFunction(
        () => (document.getElementById("secFlagsMsg")?.textContent || "").includes("verified OK"),
        null,
        { timeout: 5000 }
      );
      addCheck("offline-totp-setup-verify", totpSvgCount === 1, `totpSvgCount=${totpSvgCount}, secretLoaded=${Boolean(secret)}`);

      // Enforce requireTotpLocal: pairing WITHOUT TOTP -> 401 totpRequired; WITH TOTP -> 200
      await page.locator("#flagTotpLocal").check();
      flagsModified = true;
      await page.locator('#securityModal button:has-text("Save Feature Flags")').click();
      await page.waitForFunction(
        () => (document.getElementById("secFlagsMsg")?.textContent || "").includes("Security feature flags saved"),
        null,
        { timeout: 5000 }
      );

      const oldHref = pairUrl || "";
      await page.locator('#securityModal button:has-text("Generate Local QR")').click();
      await page.waitForFunction(
        (prev) => {
          const href = document.querySelector("#qrPairMeta a")?.getAttribute("href") || "";
          return href.includes("#pair=") && href !== prev;
        },
        oldHref,
        { timeout: 6000 }
      );
      const totpPairUrl = await page.locator("#qrPairMeta a").getAttribute("href");

      const ctx3 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page3 = await ctx3.newPage();
      attachMonitors(page3, tracker, "pair-totp-ctx3");
      try {
        tracker.allowTotpChallenge = true;
        const challengeRespPromise = page3.waitForResponse(
          (r) => r.url().includes("/api/auth/pair") && r.request().method() === "POST",
          { timeout: 10000 }
        );
        await page3.goto(totpPairUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
        const challengeResp = await challengeRespPromise;
        const challengeBody = await challengeResp.json().catch(() => ({}));
        const challengeOk = challengeResp.status() === 401 && challengeBody.totpRequired === true;
        await page3.waitForSelector("#pairTotpInput", { state: "visible", timeout: 5000 });
        tracker.allowTotpChallenge = false;

        const code2 = totpCode(secret);
        await page3.locator("#pairTotpInput").fill(code2);
        const successRespPromise = page3.waitForResponse(
          (r) => r.url().includes("/api/auth/pair") && r.request().method() === "POST",
          { timeout: 10000 }
        );
        await page3.locator('#authModal button:has-text("Pair with Code")').click();
        const successResp = await successRespPromise;
        await page3.waitForFunction(
          () => (document.getElementById("metaLine")?.textContent || "").includes("Live |"),
          null,
          { timeout: 10000 }
        );
        const totpPairOk = challengeOk && successResp.status() === 200;
        addCheck(
          "require-totp-local-enforcement",
          totpPairOk,
          `withoutTotpStatus=${challengeResp.status()}, totpRequired=${Boolean(challengeBody.totpRequired)}, withTotpStatus=${successResp.status()}`
        );
        if (!totpPairOk) {
          addDefect("critical", "totp-enforcement", `TOTP enforcement failed: challenge=${challengeResp.status()}, withTotp=${successResp.status()}`);
        }
      } finally {
        tracker.allowTotpChallenge = false;
        await ctx3.close();
      }

      // Restore requireTotpLocal: false
      await page.locator("#flagTotpLocal").uncheck();
      await page.locator('#securityModal button:has-text("Save Feature Flags")').click();
      await page.waitForFunction(
        () => (document.getElementById("secFlagsMsg")?.textContent || "").includes("Security feature flags saved"),
        null,
        { timeout: 5000 }
      );
      flagsModified = false;
      await page.locator('#securityModal button:has-text("Close")').click();
    } catch (err) {
      addCheck("modals-qr-totp", false, err.message);
      addDefect("high", "modals-qr-totp", err.message);
      await page.evaluate(() => {
        document.querySelectorAll(".modal-bg.open").forEach((el) => el.classList.remove("open"));
      }).catch(() => {});
    }

    // -------------------------------------------------------------------------
    // 6. DOM, WCAG 2.2 AA & Copy/Spelling ("Zero Broken Letter") Audit
    // -------------------------------------------------------------------------
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      const audits = [];
      for (const lang of ["en", "ar"]) {
        const curLang = await page.evaluate(() => document.documentElement.lang || "en");
        if (curLang !== lang) await page.locator("#langBtn").click();
        for (const mode of ["operate", "arena", "ops"]) {
          await page.locator(mode === "operate" ? "#modeOperate" : mode === "arena" ? "#modeArena" : "#modeOps").click();
          if (mode === "operate") await ensureOtherProjectsOpen(page);
          await page.waitForTimeout(80);
          audits.push(await auditDomView(page, `${lang}:${mode}`));
        }
      }
      // Restore EN Operate
      const curLangEnd = await page.evaluate(() => document.documentElement.lang || "en");
      if (curLangEnd !== "en") await page.locator("#langBtn").click();
      await page.locator("#modeOperate").click();

      const dupTotal = audits.reduce((s, a) => s + a.duplicateIds.length, 0);
      const strayTotal = audits.reduce((s, a) => s + a.strayTextMatches.length, 0);
      const entTotal = audits.reduce((s, a) => s + a.entityMatches.length, 0);
      const emTotal = audits.reduce((s, a) => s + a.emDashMatches.length, 0);
      const btnTotal = audits.reduce((s, a) => s + a.unnamedButtons.length, 0);
      const ctrlTotal = audits.reduce((s, a) => s + a.unlabeledControls.length, 0);
      const imgTotal = audits.reduce((s, a) => s + a.brokenImages.length, 0);

      for (const a of audits) {
        if (a.duplicateIds.length) addDefect("high", `dom:${a.view}`, `Duplicate IDs: ${JSON.stringify(a.duplicateIds)}`);
        if (a.strayTextMatches.length) addDefect("high", `copy:${a.view}`, `Stray JS tokens: ${JSON.stringify(a.strayTextMatches)}`);
        if (a.entityMatches.length) addDefect("medium", `copy:${a.view}`, `Double-escaped HTML entities: ${JSON.stringify(a.entityMatches)}`);
        if (a.emDashMatches.length) addDefect("low", `copy:${a.view}`, `Em-dash in UI text: ${JSON.stringify(a.emDashMatches)}`);
        if (a.unnamedButtons.length) addDefect("medium", `wcag:${a.view}`, `Unnamed buttons: ${JSON.stringify(a.unnamedButtons)}`);
        if (a.unlabeledControls.length) addDefect("medium", `wcag:${a.view}`, `Unlabeled form controls: ${JSON.stringify(a.unlabeledControls)}`);
        if (a.brokenImages.length) addDefect("high", `wcag:${a.view}`, `Broken/unlabeled images: ${JSON.stringify(a.brokenImages)}`);
      }

      addCheck("dom-zero-duplicate-ids", dupTotal === 0, `totalDuplicates=${dupTotal}`);
      addCheck("dom-zero-stray-text-and-entities", strayTotal === 0 && entTotal === 0, `stray=${strayTotal}, doubleEscaped=${entTotal}`);
      addCheck("dom-zero-em-dashes", emTotal === 0, `emDashes=${emTotal}`);
      addCheck("wcag-button-accessible-names", btnTotal === 0, `unnamedButtons=${btnTotal}`);
      addCheck("wcag-form-control-labels", ctrlTotal === 0, `unlabeledControls=${ctrlTotal}`);
      addCheck("wcag-images-alt-and-load", imgTotal === 0, `brokenImages=${imgTotal}`);
      metrics.domAuditsCount = audits.length;
    } catch (err) {
      addCheck("dom-wcag-audit", false, err.message);
      addDefect("high", "dom-wcag-audit", err.message);
    }

    // -------------------------------------------------------------------------
    // Finalize Pre/Post-Unlock Console, PageError, and HTTP >=400 Audit
    // -------------------------------------------------------------------------
    for (const e of tracker.preUnlockHttpErrors) {
      addDefect("low", "http-pre-unlock", `${e.status} on ${e.pathname}`);
    }
    for (const e of tracker.postUnlockPageErrors) {
      addDefect("critical", `pageerror:${e.context}`, e.message);
    }
    for (const e of tracker.postUnlockConsoleErrors) {
      addDefect("high", `console.error:${e.context}`, e.text);
    }
    for (const e of tracker.postUnlockHttpErrors) {
      addDefect(e.status >= 500 ? "critical" : "medium", `http:${e.context}`, `${e.status} on ${e.pathname}`);
    }

    const totalHttpErrors = tracker.preUnlockHttpErrors.length + tracker.postUnlockHttpErrors.length;
    const cleanTelemetry =
      tracker.postUnlockPageErrors.length === 0 &&
      tracker.postUnlockConsoleErrors.length === 0 &&
      totalHttpErrors === 0;
    addCheck(
      "zero-console-pageerror-http4xx",
      cleanTelemetry,
      `pageErrors=${tracker.postUnlockPageErrors.length}, consoleErrors=${tracker.postUnlockConsoleErrors.length}, httpErrors=${totalHttpErrors}`
    );

    await ctx1.close();
  } finally {
    if (flagsModified && initialSecFlags) {
      try {
        saveSecurityFlags(
          {
            enableQrPair: initialSecFlags.enableQrPair,
            requireTotpLocal: false,
            requireTotpRemote: initialSecFlags.requireTotpRemote,
          },
          opsDir
        );
      } catch {}
    }
    if (browser) {
      await browser.close().catch(() => {});
    }
  }

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.filter((c) => !c.ok).length;
  return {
    ok: failed === 0,
    passed,
    failed,
    durationMs: Date.now() - startedAt,
    metrics,
    checks,
    defects,
  };
}
