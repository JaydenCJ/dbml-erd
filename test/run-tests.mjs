import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parseSchema, serializeSchema, renderErSvg } from "../src/schema-engine.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const exDir = path.join(root, "examples");
const files = fs.readdirSync(exDir).sort();
assert.equal(files.length, 10, "Expected 10 production schema examples");

let passed = 0;
for (const fn of files) {
  const full = path.join(exDir, fn);
  const src = fs.readFileSync(full, "utf8");
  const fmt = fn.endsWith(".dbml") ? "dbml" : fn.endsWith(".prisma") ? "prisma" : "postgres";
  const res = parseSchema(src, fmt);
  assert.equal(res.ok, true, `${fn}: parse failed: ${JSON.stringify(res)}`);
  assert.ok(res.ast.tables.length >= 3, `${fn}: expected >=3 tables, got ${res.ast.tables.length}`);
  assert.ok(res.ast.refs.length >= 2, `${fn}: expected >=2 foreign-key refs, got ${res.ast.refs.length}`);

  const rendered = renderErSvg(res.ast);
  const svg = typeof rendered === "string" ? rendered : rendered.svg;
  assert.ok(svg.startsWith("<svg") && svg.includes("</svg>"), `${fn}: invalid SVG`);

  for (const target of ["postgres", "dbml", "prisma"]) {
    const out = serializeSchema(res.ast, target);
    const converted = typeof out === "string" ? out : out.code;
    assert.ok(converted.length > 50, `${fn}: empty ${target} conversion`);
  }

  const cliOut = execFileSync("node", [path.join(root, "bin/dbml-erd.mjs"), full, "--to", "svg"], { encoding: "utf8" });
  assert.ok(cliOut.startsWith("<svg") && cliOut.includes("</svg>"), `${fn}: CLI SVG failed`);
  passed++;
  console.log(`PASS ${fn} (${res.ast.tables.length} tables, ${res.ast.refs.length} refs, svg=${svg.length}B)`);
}
// Also save sample rendered ERD SVG into assets/ for README embedding
execFileSync("node", [path.join(root, "bin/dbml-erd.mjs"), path.join(exDir, "01-saas-billing.sql"), "-o", path.join(root, "assets/saas-billing-erd.svg")]);
console.log(`ALL ${passed}/${files.length} EXAMPLES + CLI TESTS PASSED`);
