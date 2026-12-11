#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, stripCodeFence, verifyDeliverableLocally } from "./worker.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-gtm-selftest-"));

try {
  // 1. CLI arg parsing
  const opts = parseArgs(["dry-run", "--sandbox", "only", "--license", "MIT,Apache-2.0", "--model", "qwen2.5:7b"]);
  assert.equal(opts.mode, "dry-run");
  assert.equal(opts.sandbox, "only");
  assert.deepEqual(opts.licenses, ["MIT", "Apache-2.0"]);
  assert.equal(opts.model, "qwen2.5:7b");

  // 2. Code fence stripping
  assert.equal(stripCodeFence("```js\nconst x = 1;\n```"), "const x = 1;");

  // 3. Local node:test verify-gate catches broken default import and passes valid named import
  const task = {
    id: "selftest-slugify",
    input_payload: {
      kind: "node_test_fixture",
      module_name: "slugify.js",
      required_assertions: 2,
      source: "export function slugify(s) { return String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-'); }",
    },
  };

  const broken = `import test from "node:test";\nimport assert from "node:assert/strict";\nimport slugify from "./slugify.js";\ntest("a", () => { assert.equal(slugify("Hi"), "hi"); assert.equal(slugify("A B"), "a-b"); });`;
  const badCheck = verifyDeliverableLocally(task, broken, tmpRoot);
  assert.equal(badCheck.ok, false, "Broken default import must fail local verify-gate");

  const valid = `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { slugify } from "./slugify.js";\ntest("a", () => { assert.equal(slugify("Hi"), "hi"); assert.equal(slugify("A B"), "a-b"); });`;
  const goodCheck = verifyDeliverableLocally(task, valid, tmpRoot);
  assert.equal(goodCheck.ok, true, `Valid named import must pass local verify-gate: ${goodCheck.detail}`);

  console.log("GOTOKENME LOCAL WORKER SELFTEST PASS (parseArgs, fence strip, verify-gate fail+pass)");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
