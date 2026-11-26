#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseSchema, serializeSchema, renderErSvg } from "../src/schema-engine.mjs";

function printHelp() {
  console.log(`dbml-erd — Zero-dependency PostgreSQL DDL / DBML / Prisma -> SVG ERD CLI (https://dbml.ai)

Usage:
  dbml-erd <input-file> [-o output-file] [--from postgres|dbml|prisma] [--to svg|postgres|dbml|prisma]

Examples:
  dbml-erd examples/01-saas-billing.sql -o erd.svg
  dbml-erd examples/05-nextauth-teams.prisma --to dbml -o schema.dbml
  cat schema.sql | dbml-erd - --from postgres --to svg > erd.svg
`);
}

function detectFormat(filePath, explicit) {
  if (explicit) return explicit;
  const ext = path.extname(filePath || "").toLowerCase();
  if (ext === ".dbml") return "dbml";
  if (ext === ".prisma") return "prisma";
  return "postgres";
}

const args = process.argv.slice(2);
if (!args.length || args.includes("-h") || args.includes("--help")) {
  printHelp();
  process.exit(args.length ? 0 : 1);
}

let inputPath = null;
let outputPath = null;
let fromFmt = null;
let toFmt = "svg";

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "-o" || a === "--out") {
    outputPath = args[++i];
  } else if (a === "--from" || a === "-f") {
    fromFmt = args[++i];
  } else if (a === "--to" || a === "-t") {
    toFmt = args[++i];
  } else if (!a.startsWith("-") || a === "-") {
    inputPath = a;
  }
}

if (!inputPath) {
  console.error("Error: missing input file (or \"-\" for stdin).");
  process.exit(1);
}

const source = inputPath === "-"
  ? fs.readFileSync(0, "utf8")
  : fs.readFileSync(inputPath, "utf8");

const fmt = detectFormat(inputPath === "-" ? "" : inputPath, fromFmt);
const parsed = parseSchema(source, fmt);
if (!parsed.ok || !parsed.ast) {
  console.error("Parse error:", parsed.error || parsed.message || JSON.stringify(parsed));
  process.exit(2);
}

let result;
if (toFmt === "svg") {
  const rendered = renderErSvg(parsed.ast);
  result = typeof rendered === "string" ? rendered : rendered.svg;
} else if (toFmt === "postgres" || toFmt === "dbml" || toFmt === "prisma") {
  const out = serializeSchema(parsed.ast, toFmt);
  result = typeof out === "string" ? out : out.code;
} else {
  console.error(`Unsupported --to format: ${toFmt}`);
  process.exit(1);
}

if (outputPath) {
  fs.writeFileSync(outputPath, result, "utf8");
  console.error(`Wrote ${outputPath} (${parsed.ast.tables.length} tables, ${parsed.ast.refs.length} refs, format=${toFmt})`);
} else {
  process.stdout.write(result);
}
