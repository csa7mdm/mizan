import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const IGNORE = new Set(["node_modules", ".git", "dist", "build", "_scratch", "_archive"]);
const EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".html", ".json", ".md"]);
const EM_DASH = "\u2014";
const hits = [];

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      walk(full);
    } else if (EXTS.has(path.extname(e.name)) && e.name !== "check-no-em-dash.mjs") {
      const txt = fs.readFileSync(full, "utf8");
      const lines = txt.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (line.includes(EM_DASH)) {
          hits.push(`${path.relative(ROOT, full)}:${idx + 1}`);
        }
      });
    }
  }
}

walk(ROOT);
if (hits.length) {
  console.error(`check-no-em-dash FAILED (${hits.length} hit(s)):\n` + hits.slice(0, 20).join("\n"));
  process.exit(1);
}
console.log("check-no-em-dash OK (0 hits)");
