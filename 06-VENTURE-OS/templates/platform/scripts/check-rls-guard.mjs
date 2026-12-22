import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SQL_DIRS = ["supabase/migrations", "migrations", "db/migrations"];
const violations = [];
let filesChecked = 0;
let tablesChecked = 0;

for (const rel of SQL_DIRS) {
  const dir = path.join(ROOT, rel);
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".sql")) continue;
    filesChecked++;
    const full = path.join(dir, f);
    const sql = fs.readFileSync(full, "utf8");
    const createRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_."`]+)/gi;
    let m;
    while ((m = createRe.exec(sql)) !== null) {
      tablesChecked++;
      const tbl = m[1].replace(/["`]/g, "");
      if (tbl.startsWith("public.") || !tbl.includes(".")) {
        violations.push(`${rel}/${f}: table '${tbl}' must not be created in public schema`);
      }
      const esc = tbl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rlsRe = new RegExp(`ALTER\\s+TABLE\\s+(?:ONLY\\s+)?["\`]?${esc}["\`]?\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, "i");
      if (!rlsRe.test(sql)) {
        violations.push(`${rel}/${f}: table '${tbl}' is missing ENABLE ROW LEVEL SECURITY`);
      }
    }
  }
}

if (violations.length) {
  console.error(`check-rls-guard FAILED (${violations.length} violation(s)):\n` + violations.join("\n"));
  process.exit(1);
}
console.log(`check-rls-guard OK (files=${filesChecked}, tables=${tablesChecked}, violations=0)`);
