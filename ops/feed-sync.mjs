#!/usr/bin/env node
/**
 * Mizan Zero-Server Federated Knowledge Subscriber (ops/feed-sync.mjs)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Pulls Ed25519-signed lesson JSON envelopes from a Git repo URL or local directory,
 * verifies EVERY lesson with zero-trust verifyLesson() + scanInboundMarkdown(),
 * rejects unsigned, tampered, oversized (>16 KB), or prompt-injected entries,
 * and writes ONLY verified lessons into knowledge/community/<domain>.md so hub-mcp
 * SQLite FTS5 indexes them automatically with zero prompt-prefix bloat.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyLesson, scanInboundMarkdown } from "./distill-lesson.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");

function collectJsonFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsonFiles(full, out);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".json")) out.push(full);
  }
  return out;
}

export function syncCommunityFeed({ source, brainRoot = DEFAULT_BRAIN_ROOT, trustedKeyIds = null } = {}) {
  if (!source) throw new Error("source (git URL or local folder path) is required");

  const isGitUrl = /^https?:\/\/|^git@/i.test(source);
  let scanDir = source;
  let tmpClone = null;

  try {
    if (isGitUrl) {
      tmpClone = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-feed-"));
      execFileSync("git", ["clone", "--depth", "1", "--", source, tmpClone], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 30000,
      });
      scanDir = tmpClone;
    } else {
      scanDir = path.resolve(source);
      if (!fs.existsSync(scanDir)) {
        throw new Error(`Feed source directory does not exist: ${scanDir}`);
      }
    }

    const trustedSet = Array.isArray(trustedKeyIds) && trustedKeyIds.length ? new Set(trustedKeyIds) : null;
    const files = collectJsonFiles(scanDir);
    const accepted = [];
    const rejected = [];

    for (const file of files) {
      let envelope;
      try {
        envelope = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (err) {
        rejected.push({ file: path.basename(file), reason: `Invalid JSON: ${err.message}` });
        continue;
      }

      const check = verifyLesson(envelope);
      if (!check.ok) {
        rejected.push({ file: path.basename(file), reason: check.reason });
        continue;
      }

      if (trustedSet && !trustedSet.has(check.keyId)) {
        rejected.push({ file: path.basename(file), reason: `Untrusted signer keyId: ${check.keyId}` });
        continue;
      }

      // Render as clean single-line markdown bullet and re-scan the rendered markdown
      const p = check.payload;
      const stepsText = (p.mitigation_steps || []).join(" -> ");
      const bullet =
        `- [${p.domain_tag || "general"}] (${p.published_month || "n/a"}, key:${check.keyId.slice(0, 8)}` +
        `${p.tool_and_version ? `, ${p.tool_and_version}` : ""}) ` +
        `${p.root_cause_summary} | Fix: ${stepsText}` +
        `${p.verification_template ? ` | Verify: ${p.verification_template}` : ""}`;

      const mdCheck = scanInboundMarkdown(bullet);
      if (!mdCheck.safe) {
        rejected.push({
          file: path.basename(file),
          reason: `Rendered markdown failed safety scan: ${mdCheck.findings.map((f) => f.rule).join(", ")}`,
        });
        continue;
      }

      accepted.push({
        file: path.basename(file),
        keyId: check.keyId,
        domain: (p.domain_tag || "general").replace(/[^a-z0-9_-]+/gi, "-").toLowerCase(),
        bullet,
      });
    }

    const communityDir = path.join(brainRoot, "knowledge", "community");
    fs.mkdirSync(communityDir, { recursive: true });

    // Group accepted lessons by domain and write deterministic markdown files
    const byDomain = new Map();
    for (const item of accepted) {
      if (!byDomain.has(item.domain)) byDomain.set(item.domain, []);
      byDomain.get(item.domain).push(item.bullet);
    }

    const writtenFiles = [];
    for (const [domain, bullets] of byDomain.entries()) {
      const outFile = path.join(communityDir, `${domain}.md`);
      const content = [
        `# Community Verified Lessons: ${domain}`,
        "",
        `> Synced via \`ops/feed-sync.mjs\` (Ed25519 signature + zero-trust scan verified).`,
        "",
        ...bullets,
        "",
      ].join("\n");
      fs.writeFileSync(outFile, content, "utf8");
      writtenFiles.push(outFile);
    }

    return {
      ok: true,
      scanned: files.length,
      acceptedCount: accepted.length,
      rejectedCount: rejected.length,
      writtenFiles,
      rejected,
    };
  } finally {
    if (tmpClone) {
      try {
        fs.rmSync(tmpClone, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
      } catch {}
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  const getArg = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };
  const source = getArg("--source");
  if (!source) {
    console.log(
      "Mizan Zero-Server Signed Feed Subscriber\n" +
        "Usage:\n" +
        "  node ops/feed-sync.mjs --source <git-url-or-local-dir> [--trusted-keys key1,key2]"
    );
    process.exit(0);
  }
  const trustedRaw = getArg("--trusted-keys");
  const trustedKeyIds = trustedRaw ? trustedRaw.split(",").map((s) => s.trim()).filter(Boolean) : null;
  const res = syncCommunityFeed({ source, trustedKeyIds });
  console.log(JSON.stringify(res, null, 2));
}
