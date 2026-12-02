import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const IGNORE = new Set(["node_modules", ".git", "dist", "build", "_scratch", "_archive", "scripts"]);
const EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".json"]);
// Flag hardcoded cloud/machine-specific paths or URLs in source code
const PATTERNS = [
  { name: "hardcoded-windows-user-path", re: /[A-Za-z]:\\Users\\[^\\\s]+/ },
  { name: "hardcoded-localhost-port", re: /http:\/\/127\.0\.0\.1:\d{4}/ },
];
const hits = [];

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      walk(full);
    } else if (EXTS.has(path.extname(e.name))) {
      const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
      lines.forEach((line, idx) => {
        for (const p of PATTERNS) {
          if (p.re.test(line)) hits.push(`${path.relative(ROOT, full)}:${idx + 1} [${p.name}]`);
        }
      });
    }
  }
}

walk(ROOT);
if (hits.length) {
  console.error(`check-portability FAILED (${hits.length} hit(s)):\n` + hits.slice(0, 20).join("\n"));
  process.exit(1);
}
console.log("check-portability OK (0 hits)");
