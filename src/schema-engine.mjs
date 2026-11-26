export const SUPPORTED_SPEC = {
  types: [
    "smallint", "int", "bigint", "boolean", "text", "varchar(n)", "char(n)",
    "real", "double precision", "decimal(p,s)", "uuid", "date", "time",
    "timetz", "timestamp", "timestamptz", "json", "jsonb", "bytea",
  ],
  constraints: ["PRIMARY KEY", "FOREIGN KEY", "NOT NULL", "UNIQUE", "DEFAULT"],
  unsupported: [
    "CHECK", "EXCLUDE", "partial and expression indexes", "triggers",
    "composite keys and relations", "referential actions and deferrability",
    "generated columns", "enums", "arrays", "implicit many-to-many relations",
    "Prisma client-side defaults",
  ],
};

export const PUBLIC_EXAMPLES = [
  {
    id: "blog", title: "Users & posts", format: "dbml",
    code: "Table users {\n  id int [pk]\n}\n\nTable posts {\n  id int [pk]\n  author_id int [not null, ref: > users.id]\n}\n",
  },
  {
    id: "commerce", title: "E-commerce orders", format: "postgres",
    code: "CREATE TABLE customers (\n  id int PRIMARY KEY,\n  email text NOT NULL UNIQUE\n);\n\nCREATE TABLE orders (\n  id int PRIMARY KEY,\n  customer_id int NOT NULL REFERENCES customers(id),\n  total decimal(12,2) NOT NULL DEFAULT 0\n);\n",
  },
  {
    id: "saas", title: "Multi-tenant SaaS", format: "prisma",
    code: "model tenants {\n  id Int @id\n  slug String @unique\n  workspaces workspaces[]\n}\n\nmodel workspaces {\n  id Int @id\n  tenant_id Int\n  name String\n  tenant tenants @relation(fields: [tenant_id], references: [id])\n}\n",
  },
];

class SchemaError extends Error {
  constructor(at, message, code) {
    super(message);
    this.location = { line: at.line, column: at.column, message };
    this.code = code;
  }
}

function fail(at, message, code) {
  throw new SchemaError(at, message, code);
}

// encodeInto stops before a partial UTF-8 character, just like pg_mbcliplen.
const pgNameBytes = new Uint8Array(63), pgEncoder = new TextEncoder();
function pgNameKey(name) {
  if (name.length <= 21) return name;
  return name.slice(0, pgEncoder.encodeInto(name, pgNameBytes).read);
}

// Every token retains its source span, including multiline strings and SQL function bodies.
function tokenize(code, format) {
  const tokens = [];
  let i = 0, line = 1, column = 1;
  const word = /[\p{L}_][\p{L}\p{M}\p{N}_$]*/uy;
  const number = /(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/y;
  const whitespace = /\s+/y;
  const dollar = /\$(?:[A-Za-z_]\w*)?\$/y;
  function match(re) {
    re.lastIndex = i;
    return re.exec(code)?.[0];
  }
  function consume(end, kind, value) {
    const start = i;
    const raw = code.slice(start, end);
    const at = { start, line, column };
    const lines = raw.split(/\r\n|[\r\n]/);
    line += lines.length - 1;
    column = lines.length === 1 ? column + raw.length : lines.at(-1).length + 1;
    i = end;
    if (kind) tokens.push({
      ...at, end, endLine: line, endColumn: column, kind, raw, value: value ?? raw,
      key: kind === "word" ? (format === "postgres" ? raw.replace(/[A-Z]+/g, s => s.toLowerCase()) : raw.toLowerCase())
        : kind === "symbol" ? raw : null,
    });
  }
  while (i < code.length) {
    const c = code[i];
    const space = match(whitespace);
    if (space) { consume(i + space.length); continue; }
    if (code.startsWith(format === "postgres" ? "--" : "//", i)) {
      const newline = /[\r\n]/g;
      newline.lastIndex = i;
      consume(newline.exec(code)?.index ?? code.length);
      continue;
    }
    if (code.startsWith("/*", i)) {
      let end = i + 2, depth = 1;
      while (end < code.length && depth) {
        if (code.startsWith("/*", end)) { depth++; end += 2; }
        else if (code.startsWith("*/", end)) { depth--; end += 2; }
        else end++;
      }
      if (depth) fail({ line, column }, "Unterminated block comment.");
      consume(end);
      continue;
    }
    const delimiter = c === "$" && format === "postgres" && match(dollar);
    if (delimiter) {
      const end = code.indexOf(delimiter, i + delimiter.length);
      if (end < 0) fail({ line, column }, "Unterminated dollar-quoted string.");
      consume(end + delimiter.length, "string", code.slice(i + delimiter.length, end));
      continue;
    }
    if (c === "'" || c === '"' || (c === "`" && format === "dbml")) {
      const quote = format === "dbml" && code.startsWith("'''", i) ? "'''" : c;
      let end = i + quote.length, value = "", closed = false;
      while (end < code.length) {
        if (code.startsWith(quote, end)) {
          end += quote.length;
          if (format === "postgres" && code.startsWith(quote, end)) {
            value += quote; end += quote.length; continue;
          }
          closed = true; break;
        }
        if (code[end] === "\\" && format !== "postgres" && end + 1 < code.length) {
          const escaped = code[++end];
          const escapes = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
          value += Object.hasOwn(escapes, escaped) ? escapes[escaped] : escaped;
          end++;
        } else value += code[end++];
      }
      if (!closed) fail({ line, column }, "Unterminated quoted value.");
      if (format === "prisma" && c === '"') {
        try { value = JSON.parse(code.slice(i, end)); }
        catch { fail({ line, column }, "Invalid Prisma string literal."); }
      }
      const kind = c === '"' && format !== "prisma" ? "identifier" : c === "`" ? "expression" : "string";
      consume(end, kind, value);
      continue;
    }
    const ident = match(word);
    if (ident) { consume(i + ident.length, "word"); continue; }
    const numeric = match(number);
    if (numeric) { consume(i + numeric.length, "number"); continue; }
    const triple = code.slice(i, i + 3), pair = code.slice(i, i + 2);
    if (format === "postgres" && ["->>", "#>>", "!~*"].includes(triple)) consume(i + 3, "symbol");
    else if (["@@", "::", "<>", "<=", ">=", "!=", "||", "=>"].includes(pair) ||
             (format === "postgres" && ["->", "#>", "@>", "<@", "&&", "?|", "?&", "!~", "~*", "@?"].includes(pair))) consume(i + 2, "symbol");
    else consume(i + 1, "symbol");
  }
  return new Cursor(tokens, { line, column, start: i });
}

const closers = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
const isCloser = key => key === ")" || key === "]" || key === "}";

class Cursor {
  constructor(tokens, end) {
    const last = tokens.at(-1);
    this.end = { ...(end ?? { line: last?.endLine ?? 1, column: last?.endColumn ?? 1, start: last?.end ?? 0 }), kind: "end", key: null, raw: "" };
    this.tokens = tokens;
    this.i = 0;
  }
  peek(offset = 0) { return this.tokens[this.i + offset] ?? this.end; }
  get done() { return this.i >= this.tokens.length; }
  is(key) { return this.peek().key === key; }
  take() {
    if (this.done) fail(this.end, "Unexpected end of declaration.");
    return this.tokens[this.i++];
  }
  eat(key) { if (!this.is(key)) return false; this.i++; return true; }
  expect(key) {
    if (!this.eat(key)) fail(this.peek(), `Expected '${key}'.`);
  }
  finish() {
    if (!this.done) fail(this.peek(), `Unexpected '${this.peek().raw}'.`);
  }
  name(sql = false, allowKeyword = false) {
    const t = this.peek();
    if (t.kind !== "word" && t.kind !== "identifier") fail(t, "Expected an identifier.");
    this.i++;
    if (!t.value.length) fail(t, "An identifier cannot be empty.");
    if (sql && !allowKeyword) pgCheckName(t);
    return sourceName(t, sql ? "postgres" : null);
  }
  // Split only at the current nesting level. Quoted delimiters are atomic tokens.
  until(stops, oneLine = false) {
    const start = this.i;
    const stack = [];
    while (!this.done) {
      const t = this.peek();
      if (!stack.length && (stops.includes(t.key) ||
          (oneLine && this.i > start && t.line > this.peek(-1).endLine))) break;
      if (closers.has(t.key)) stack.push(t);
      else if (isCloser(t.key)) {
        if (closers.get(stack.at(-1)?.key) !== t.key) fail(t, `Unexpected '${t.raw}'.`);
        stack.pop();
      }
      this.i++;
    }
    if (stack.length) fail(stack.at(-1), `Unclosed '${stack.at(-1).raw}'.`);
    return new Cursor(this.tokens.slice(start, this.i), this.i === start ? this.peek() : undefined);
  }
  group(open, close) {
    this.expect(open);
    const inside = this.until([close]);
    this.expect(close);
    return inside;
  }
}

function nameParts(c, sql = false, allowKeyword = false) {
  const parts = [c.name(sql, allowKeyword)];
  while (c.eat(".")) parts.push(c.name(sql, allowKeyword));
  return parts;
}

function tableName(parts, at) {
  if (parts.length > 2) fail(at, "Expected a table or schema.table name.");
  return parts.length === 1 ? { name: parts[0] } : { name: parts.join("."), schema: parts[0] };
}

function nameTokensIn(c, open, close, sql = false) {
  const inside = c.group(open, close);
  const tokens = [];
  do {
    inside.name(sql);
    tokens.push(inside.peek(-1));
  } while (inside.eat(","));
  inside.finish();
  return tokens;
}

function sourceName(token, format) {
  return format === "postgres" ? pgNameKey(token.kind === "word" ? token.key : token.value) : token.value;
}

// Bind identifiers while their grammatical role and owning table are known.
// Resolve forward declarations and DBML aliases after the complete file is read.
function bindColumn(ctx, table, token) {
  if (ctx.edit && sourceName(token, ctx.format) === ctx.edit.oldName) {
    ctx.edit.uses.push({ table, token });
  }
}

function sqlColumnNames(ctx, c, table) {
  return nameTokensIn(c, "(", ")", true).map(token => {
    bindColumn(ctx, table, token);
    return sourceName(token, "postgres");
  });
}

function uncertainUse(ctx, table, token) {
  ctx.edit.uses.push({ table, token, uncertain: true });
}

function opaqueUses(ctx, table, tokens, embedded = false) {
  if (!ctx.edit) return;
  for (const token of tokens) {
    if ((["word", "identifier"].includes(token.kind) && sourceName(token, ctx.format) === ctx.edit.oldName) ||
        ((token.kind === "expression" || (embedded && token.kind === "string")) &&
          token.value.toLowerCase().includes(ctx.edit.oldName.toLowerCase()))) {
      uncertainUse(ctx, table, token);
    }
  }
}

function warn(ctx, at, message) {
  ctx.warnings.push({ line: at.line, snippet: ctx.lines[at.line - 1].trim(), message });
}

function newColumn(name, type) {
  return { name, type, pk: false, notNull: false, unique: false, defaultVal: null, ref: null };
}

function addTable(ctx, name, at) {
  if (ctx.tables.has(name.name)) fail(at, `Duplicate table '${name.name}'.`, "42P07");
  const table = { ...name, columns: [], line: at.line };
  ctx.tables.set(table.name, table);
  return table;
}

function addColumn(table, col, at) {
  if (table.columns.some(existing => existing.name === col.name)) fail(at, `Duplicate column '${col.name}'.`, "42701");
  if (col.pk && table.columns.some(existing => existing.pk)) fail(at, "A table may declare only one primary key.", "42P16");
  if (col.pk) col.notNull = true;
  table.columns.push(col);
}

function addRef(ctx, fromTable, fromCol, toTable, toCol, at, relation) {
  ctx.pendingRefs.push({ fromTable, fromCol, toTable, toCol, at, relation });
}

function resolveTable(ctx, name) {
  const actual = ctx.aliases.get(name) ?? name;
  return ctx.tables.get(actual) ?? ctx.tables.get("public." + actual) ??
    (ctx.format === "postgres" && actual.startsWith("public.") ? ctx.tables.get(actual.slice(7)) : undefined);
}

function findTable(ctx, name, at) {
  const table = resolveTable(ctx, name);
  if (!table) fail(at, `Unknown table '${name}'.`, "42P01");
  return table;
}

function findColumn(table, name, at) {
  const col = table.columns.find(c => c.name === name);
  if (!col) fail(at, `Unknown column '${table.name}.${name}'.`, "42703");
  return col;
}

const noTables = "No table definitions found. Add at least one table to render a diagram.";

function finishAst(ctx) {
  if (!ctx.tables.size) fail({ line: 1, column: 1 }, noTables);
  for (const { tableName, colName, key, at } of ctx.keys) {
    const table = findTable(ctx, tableName, at);
    const col = findColumn(table, colName, at);
    if (key === "pk" && table.columns.some(other => other !== col && other.pk)) fail(at, "A table may declare only one primary key.", "42P16");
    col[key] = true;
    if (key === "pk") col.notNull = true;
  }
  for (const ref of ctx.pendingRefs) {
    if (ref.relation !== "-") continue;
    const owner = findColumn(findTable(ctx, ref.fromTable, ref.at), ref.fromCol, ref.at);
    if (!owner.pk) owner.unique = true;
  }
  const refs = [], seen = new Set();
  for (const pending of ctx.pendingRefs) {
    const { fromTable, fromCol, toTable, at } = pending;
    const from = findTable(ctx, fromTable, at), to = findTable(ctx, toTable, at);
    const col = findColumn(from, fromCol, at);
    const primary = to.columns.filter(column => column.pk);
    const toCol = pending.toCol ?? (primary.length === 1 ? primary[0].name : null);
    if (toCol === null) fail(at, "REFERENCES without a column requires one target primary key.");
    const target = findColumn(to, toCol, at);
    const relation = pending.relation ?? (col.pk || col.unique ? "-" : ">");
    if (relation !== "<>" && !target.pk && !target.unique) {
      fail(at, `Foreign key target '${to.name}.${toCol}' must have a PRIMARY KEY or UNIQUE constraint.`, "42830");
    }
    if (ctx.format === "postgres") checkSqlForeignTypes(from, col, to, target, at);
    const key = JSON.stringify([from.name, fromCol, to.name, toCol, relation === "<" ? ">" : relation]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (relation !== "<>") col.ref ??= { table: to.name, column: toCol };
    refs.push({ fromTable: from.name, fromCol, toTable: to.name, toCol, relation, line: at.line });
  }
  return { tables: [...ctx.tables.values()], refs };
}

const aliases = new Map(Object.entries({
  integer: "int", int4: "int", int2: "smallint", int8: "bigint", bool: "boolean",
  float4: "real", float8: "double precision", float: "double precision", numeric: "decimal",
  character: "char", "character varying": "varchar", "timestamp without time zone": "timestamp",
  "timestamp with time zone": "timestamptz", "time without time zone": "time", "time with time zone": "timetz",
}));
const knownTypes = new Set(SUPPORTED_SPEC.types.map(type => type.split("(")[0]));
const serialTypes = new Map([["serial", "int"], ["smallserial", "smallint"], ["bigserial", "bigint"], ["serial4", "int"], ["serial2", "smallint"], ["serial8", "bigint"]]);
const autoDefault = "autoincrement()";
const sqlString = value => "'" + value.replaceAll("'", "''") + "'";

const sqlFamilies = new Map(Object.entries({
  smallint: "integer", int: "integer", bigint: "integer",
  text: "string", varchar: "string", char: "string",
  real: "float", "double precision": "float",
  date: "datetime", timestamp: "datetime", timestamptz: "datetime",
}));

function sqlTypeFamily(type) {
  const base = type.replace(/\(\d+(?:,-?\d+)?\)((?:\[\])*)$/, "$1").replace(/(?:\[\]){2,}$/, "[]");
  // UUID, decimal, boolean, bytea, json and jsonb each have distinct equality semantics.
  return sqlFamilies.get(base) ?? base;
}

function checkSqlForeignTypes(from, col, to, target, at) {
  const source = sqlTypeFamily(col.type), dest = sqlTypeFamily(target.type);
  // PostgreSQL can also coerce the FK to the referenced index's input type.
  if (source === dest || (source === "integer" && dest === "decimal") ||
      (["integer", "decimal"].includes(source) && dest === "float")) return;
  fail(at, `Incompatible foreign key types: '${from.name}.${col.name}' (${col.type}) references '${to.name}.${target.name}' (${target.type}).`, "42804");
}

function arraySuffix(ctx, c, type) {
  while (c.is("[") && c.peek(1).key === "]") {
    const bracket = c.take(); c.expect("]"); type += "[]";
    warn(ctx, bracket, "Array type retained as a database type because portable scalar lists are unsupported.");
  }
  return type;
}

function readType(ctx, c) {
  const at = c.peek();
  if (["primary", "not", "null", "unique", "default", "references", "constraint", "check", "foreign"].includes(at.key)) {
    fail(at, "Expected a column type before the constraint.");
  }
  let name = c.name(ctx.format === "postgres", true);
  // DBML uses a quoted token for a multi-word built-in such as "double precision".
  if (at.kind === "identifier" && ctx.format === "dbml" &&
      /^(double precision|(?:time|timestamp)(?:\(\d+\))? (?:with|without) time zone|character varying)(?:\(\d+\))?$/i.test(name)) {
    const nested = tokenize(name, "postgres");
    const { type, serial } = readType(ctx, nested);
    nested.finish();
    return { type: arraySuffix(ctx, c, type), serial };
  }
  const lower = name.toLowerCase();
  if (c.is(".")) {
    const parts = [pgIdentifier(name)];
    while (c.eat(".")) parts.push(pgIdentifier(c.name(ctx.format === "postgres", true)));
    name = parts.join(".");
  } else if ((at.kind !== "identifier" || name === lower) &&
      (knownTypes.has(lower) || aliases.has(lower) || serialTypes.has(lower) || lower === "double")) {
    name = lower;
  } else {
    name = pgIdentifier(name);
  }
  if (name === "double") { c.expect("precision"); name += " precision"; }
  if (name === "character" && c.eat("varying")) name += " varying";
  let params = "";
  if (c.is("(")) {
    const list = c.group("(", ")");
    const values = [];
    do {
      const negative = ["numeric", "decimal"].includes(name) && values.length === 1 && list.eat("-");
      if (list.peek().kind !== "number" || !/^\d+$/.test(list.peek().raw)) fail(list.peek(), "Expected an integer type parameter.");
      values.push((negative ? "-" : "") + list.take().raw);
    } while (list.eat(","));
    list.finish();
    params = "(" + values.join(",") + ")";
  }
  if ((name === "time" || name === "timestamp") && (c.is("with") || c.is("without"))) {
    name += " " + c.take().key + " time zone"; c.expect("time"); c.expect("zone");
  }
  if (name === "float" && params) {
    const precision = Number(params.slice(1, -1));
    if (!Number.isInteger(precision) || precision < 1 || precision > 53) fail(at, "PostgreSQL FLOAT precision must be between 1 and 53.");
    name = precision <= 24 ? "real" : "double precision";
    params = "";
  }
  name = aliases.get(name) ?? name;
  const serial = serialTypes.get(name);
  if (!serial && !knownTypes.has(name)) warn(ctx, at, `Type '${name}' is retained as a database type because it has no portable scalar mapping.`);
  return { type: arraySuffix(ctx, c, (serial ?? name) + params), serial: !!serial };
}

// PostgreSQL precedence, lowest first. Infer only known operand types.
const sqlPrecedence = new Map([
  ["or"], ["and"], ["not"], ["is", "isnull", "notnull"], ["=", "<>", "!=", "<", ">", "<=", ">="],
  ["between", "in", "like", "ilike", "similar"],
  ["||", "->", "->>", "#>", "#>>", "@>", "<@", "&&", "?", "?|", "?&", "@?", "@@", "~", "~*", "!~", "!~*"],
  ["+", "-"], ["*", "/", "%"], ["^"], ["at"],
].flatMap((level, index) => level.map(op => [op, index + 1])));
const arithmetic = new Set(["+", "-", "*", "/", "%", "^"]);
const comparisonOps = new Set(["=", "<>", "!=", "<", ">", "<=", ">="]);
const pgSystemColumns = new Set(["tableoid", "cmax", "xmax", "cmin", "xmin", "ctid"]);
const nonArithmeticFamilies = new Set(["boolean", "string", "uuid", "json", "jsonb", "bytea", "record"]);
const isNumericFamily = type => ["integer", "decimal", "float"].includes(type);
function areComparableSqlFamilies(left, right) {
  if (!left || !right || left === right) return true;
  if (isNumericFamily(left) && isNumericFamily(right)) return true;
  return false;
}
function isDefaultCompatible(exprType, colFamily) {
  if (!exprType || !colFamily || exprType === colFamily) return true;
  if (isNumericFamily(colFamily)) return isNumericFamily(exprType);
  if (colFamily === "boolean") return exprType === "boolean";
  if (colFamily === "string") return true;
  if (["datetime", "uuid", "bytea", "json", "jsonb", "time", "timetz"].includes(colFamily)) {
    return !isNumericFamily(exprType) && exprType !== "boolean";
  }
  return true;
}
const nonBoolean = type => (knownTypes.has(type) && type !== "boolean") ||
  isNumericFamily(type) || type === "string" || type === "datetime" || Boolean(type?.endsWith("[]"));
const sqlConstants = new Set(("true false null current_catalog current_date current_role current_schema current_time current_timestamp " +
  "current_user localtime localtimestamp session_user system_user user").split(" "));

// Walk operands, including nested groups and arguments. Defaults keep their SQL
// text. In a table expression the optional visitor receives only column operands.
function sqlExpression(ctx, c, onColumn, minimum = 0) {
  const expression = (cursor, precedence) => sqlExpression(ctx, cursor, onColumn, precedence);
  const context = onColumn ? "CHECK" : "DEFAULT";
  const castType = cursor => sqlTypeFamily(readType({ ...ctx, warnings: [] }, cursor).type);
  function argumentsIn(list) {
    if (list.done) return;
    do {
      if (list.peek(1).key === "=>") { list.name(true); list.expect("=>"); }
      expression(list);
    } while (list.eat(","));
    list.finish();
  }
  function operand() {
    const at = c.peek();
    let type = null;
    if (c.eat("not")) {
      if (nonBoolean(expression(c, sqlPrecedence.get("not")))) fail(at, "NOT requires a boolean operand.", "42804");
      return "boolean";
    } else if (c.eat("+") || c.eat("-")) {
      type = expression(c, sqlPrecedence.get("at") + 1);
      if (type === "boolean") fail(at, `Operator '${at.raw}' does not accept a boolean in ${context}.`, "42883");
      return type;
    } else if (c.is("(")) {
      const group = c.group("(", ")");
      type = expression(group);
      while (group.eat(",")) { expression(group); type = "record"; }
      group.finish();
    } else if (at.kind === "string" || at.kind === "number") {
      c.take();
      if (at.kind === "number") type = "decimal";
    } else if (c.eat("case")) {
      if (!c.is("when")) expression(c);
      c.expect("when");
      do {
        expression(c); c.expect("then"); expression(c);
      } while (c.eat("when"));
      if (c.eat("else")) expression(c);
      c.expect("end");
    } else if (c.eat("cast")) {
      const args = c.group("(", ")");
      expression(args); args.expect("as"); type = castType(args); args.finish();
    } else if (c.is("extract") && c.peek(1).key === "(") {
      c.take();
      const args = c.group("(", ")");
      if (args.peek().kind === "string") args.take();
      else args.name();
      args.expect("from"); expression(args); args.finish(); type = "decimal";
    } else if (c.eat("array")) {
      argumentsIn(c.group("[", "]"));
    } else if (at.kind === "word" || at.kind === "identifier") {
      if (["default", "select", "references", "constraint", "then", "else", "end", "when", "check", "primary", "foreign", "and", "or"].includes(at.key)) {
        fail(at, `Expected an operand in ${context} expression.`);
      }
      const parts = nameParts(c, true, true), token = c.peek(-1);
      if (c.is("(")) argumentsIn(c.group("(", ")"));
      else if (c.peek().kind === "string") {
        c.take(); // e.g. DATE '2026-01-01'
        type = sqlTypeFamily(aliases.get(parts.join(".")) ?? parts.join("."));
      } else if (sqlConstants.has(at.key) && parts.length === 1) {
        if (at.key === "true" || at.key === "false") type = "boolean";
      } else {
        pgCheckName(at);
        if (!onColumn) fail(at, "Expected a literal, constant or function call in DEFAULT.");
        type = onColumn(parts, token);
      }
    } else fail(at, `Expected an operand in ${context} expression.`);
    while (c.is("::") || c.is("[") || c.is("collate")) {
      if (c.eat("::")) type = castType(c);
      else if (c.eat("collate")) nameParts(c, true);
      else {
        const index = c.group("[", "]");
        if (!index.is(":")) expression(index);
        if (index.eat(":")) {
          if (!index.done) expression(index);
        } else type = type?.endsWith("[]") ? sqlTypeFamily(type.slice(0, -2)) : null;
        index.finish();
      }
    }
    return type;
  }
  let left = operand();
  while (!c.done) {
    const negated = c.is("not") && ["between", "in", "like", "ilike", "similar"].includes(c.peek(1).key);
    const op = c.peek(negated ? 1 : 0);
    const precedence = sqlPrecedence.get(op.key);
    if (!precedence || op.key === "not" || precedence < minimum) break;
    if (negated) c.take();
    c.take();
    const rightOperand = () => expression(c, precedence + 1);
    if (op.key === "between") {
      c.eat("symmetric") || c.eat("asymmetric");
      rightOperand(); c.expect("and"); rightOperand(); left = "boolean";
    } else if (op.key === "in") {
      const choices = c.group("(", ")");
      if (choices.done) fail(choices.end, "Expected an operand in IN list.");
      argumentsIn(choices); left = "boolean";
    } else if (op.key === "at") {
      c.expect("time"); c.expect("zone"); rightOperand(); left = null;
    } else if (op.key === "is") {
      c.eat("not");
      if (c.eat("distinct")) { c.expect("from"); rightOperand(); }
      else if (!c.eat("null") && !c.eat("true") && !c.eat("false")) c.expect("unknown");
      left = "boolean";
    } else if (op.key === "isnull" || op.key === "notnull") left = "boolean";
    else {
      if (op.key === "similar") c.expect("to");
      const right = rightOperand();
      if (["like", "ilike", "similar"].includes(op.key) && c.eat("escape")) rightOperand();
      if (arithmetic.has(op.key)) {
        if (nonArithmeticFamilies.has(left) || nonArithmeticFamilies.has(right)) {
          fail(op, `Operator '${op.raw}' is undefined for ${left ?? "unknown"} and ${right ?? "unknown"} in ${context}.`, "42883");
        }
        left = isNumericFamily(left) && isNumericFamily(right) ? "decimal" : null;
      } else if (comparisonOps.has(op.key)) {
        if (!areComparableSqlFamilies(left, right)) {
          fail(op, `Operator '${op.raw}' is undefined for ${left} and ${right} in ${context}.`, "42883");
        }
        left = "boolean";
      } else if ((op.key === "and" || op.key === "or") && (nonBoolean(left) || nonBoolean(right))) {
        fail(op, `${op.raw.toUpperCase()} requires boolean operands.`, "42804");
      } else left = ["||", "->", "#>", "->>", "#>>"].includes(op.key) ? null : "boolean";
    }
  }
  return left;
}

function sqlDefault(ctx, c, colType = null) {
  const start = c.peek();
  const exprType = sqlExpression(ctx, c);
  if (colType && !isDefaultCompatible(exprType, sqlTypeFamily(colType))) {
    fail(start, `Default expression of type '${exprType}' is incompatible with column type '${colType}'.`, "42804");
  }
  const value = ctx.code.slice(start.start, c.peek(-1).end);
  return /^(true|false|null)$/i.test(value) ? value.toLowerCase() : value;
}

function sqlReferences(ctx, c, from, columns, at) {
  const table = tableName(nameParts(c, true), at);
  const targets = c.is("(") ? sqlColumnNames(ctx, c, table.name) : [null];
  if (columns.length !== 1 || targets.length !== 1) {
    ctx.sql.compositeRefs.push({ from, columns, to: table.name, targets, at });
    warn(ctx, at, "Composite FOREIGN KEY omitted; only single-column relations can be represented.");
  } else addRef(ctx, from, columns[0], table.name, targets[0], at);
}

function sqlConstraintOption(ctx, c, table) {
  const at = c.peek();
  if (c.eat("on")) {
    if (!c.eat("update")) c.expect("delete");
    if (c.eat("no")) c.expect("action");
    else if (c.eat("set")) { if (!c.eat("null")) c.expect("default"); }
    else if (!c.eat("cascade")) c.expect("restrict");
    if (c.is("(")) sqlColumnNames(ctx, c, table);
  } else if (c.eat("match")) {
    if (!c.eat("full") && !c.eat("partial")) c.expect("simple");
  } else if (c.eat("initially")) {
    if (!c.eat("deferred")) c.expect("immediate");
  } else if (c.is("not") && ["deferrable", "valid"].includes(c.peek(1).key)) { c.take(); c.take(); }
  else if (!c.eat("deferrable")) return false;
  warn(ctx, at, `Constraint option '${ctx.code.slice(at.start, c.peek(-1).end)}' is unsupported and omitted.`);
  return true;
}

function bindSqlExpression(ctx, table, tokens) {
  if (!ctx.edit) return;
  const candidate = tokens.find(t => ["word", "identifier"].includes(t.kind) && sourceName(t, "postgres") === ctx.edit.oldName);
  if (!candidate) return;
  const owner = resolveTable(ctx, table);
  const qualifiers = new Set([table, owner && physicalName(owner)]);
  const expression = new Cursor(tokens);
  try {
    sqlExpression(ctx, expression, (parts, token) => {
      const qualifier = parts.slice(0, -1).join(".");
      if (parts.length === 1 || qualifiers.has(qualifier) || (owner && resolveTable(ctx, qualifier) === owner)) {
        bindColumn(ctx, table, token);
      } else if (parts.includes(ctx.edit.oldName)) uncertainUse(ctx, table, token);
    });
    expression.finish();
  } catch (error) {
    if (!(error instanceof SchemaError)) throw error;
    // Unmodeled predicates may contain the same spelling in a non-column role.
    uncertainUse(ctx, table, candidate);
  }
}

function sqlCheck(ctx, c, at, table) {
  const body = c.group("(", ")");
  if (body.done) fail(at, "CHECK requires an expression.");
  ctx.sql.checks.push({ table, body, at });
  if (c.eat("no")) c.expect("inherit");
  warn(ctx, at, "CHECK expression omitted; the diagram does not model row predicates.");
}

function sqlTableConstraint(ctx, c, name) {
  if (c.eat("constraint")) c.name(true);
  const at = c.peek();
  if (c.eat("primary") || c.eat("unique")) {
    const key = at.key === "primary" ? "pk" : "unique";
    if (key === "pk") c.expect("key");
    const columns = sqlColumnNames(ctx, c, name);
    if (key === "pk") ctx.sql.primaryKeys.push({ table: name, columns, at });
    if (columns.length === 1) ctx.keys.push({ tableName: name, colName: columns[0], key, at });
    else warn(ctx, at, `Composite ${key === "pk" ? "PRIMARY KEY" : "UNIQUE"} omitted; a group key cannot be assigned to individual columns.`);
  } else if (c.eat("foreign")) {
    c.expect("key");
    const columns = sqlColumnNames(ctx, c, name);
    c.expect("references");
    sqlReferences(ctx, c, name, columns, at);
  } else if (c.eat("check")) sqlCheck(ctx, c, at, name);
  else if (c.eat("exclude")) {
    if (c.eat("using")) c.name(true);
    opaqueUses(ctx, name, c.group("(", ")").tokens);
    warn(ctx, at, "EXCLUDE constraint omitted; exclusion operators are unsupported.");
    opaqueUses(ctx, name, c.until([]).tokens);
  } else fail(at, "Expected a table constraint.");
  while (sqlConstraintOption(ctx, c, name)) { /* consume all modifiers */ }
  c.finish();
}

const tableConstraints = ["constraint", "primary", "unique", "foreign", "check", "exclude"];

function sqlColumn(ctx, c, table) {
  const at = c.peek();
  const name = c.name(true);
  if (pgSystemColumns.has(name)) fail(at, `Column name '${name}' conflicts with a PostgreSQL system column.`, "42701");
  bindColumn(ctx, table.name, at);
  const { type, serial } = readType(ctx, c);
  const col = newColumn(name, type);
  if (serial) { col.defaultVal = autoDefault; col.notNull = true; }
  let declaredNotNull = serial || undefined;
  while (!c.done) {
    const setting = c.peek();
    if (c.eat("constraint")) { c.name(true); continue; }
    if (sqlConstraintOption(ctx, c, table.name)) continue;
    if (c.eat("primary")) {
      c.expect("key"); col.pk = true;
      ctx.sql.primaryKeys.push({ table: table.name, columns: [name], at: setting });
    } else if (c.is("not") || c.is("null")) {
      const notNull = c.eat("not"); c.expect("null");
      if (declaredNotNull !== undefined && declaredNotNull !== notNull) {
        fail(setting, `Conflicting NULL and NOT NULL declarations for column '${name}'.`, "42601");
      }
      declaredNotNull = col.notNull = notNull;
    }
    else if (c.eat("unique")) col.unique = true;
    else if (c.eat("default")) {
      if (col.defaultVal !== null) fail(setting, `Duplicate DEFAULT for column '${name}'.`);
      col.defaultVal = sqlDefault(ctx, c, col.type);
    }
    else if (c.eat("references")) sqlReferences(ctx, c, table.name, [name], setting);
    else if (c.eat("check")) sqlCheck(ctx, c, setting, table.name);
    else if (c.eat("generated")) {
      const always = c.eat("always");
      if (!always) { c.expect("by"); c.expect("default"); }
      c.expect("as");
      if (c.eat("identity")) {
        if (col.defaultVal !== null) fail(setting, `Column '${name}' already has a DEFAULT.`);
        col.defaultVal = autoDefault; col.notNull = true;
        if (always) warn(ctx, setting, "GENERATED ALWAYS identity normalized to portable auto-increment; explicit-insert restrictions are unsupported.");
        if (c.is("(")) { const options = c.peek(); c.group("(", ")"); warn(ctx, options, "Identity sequence options omitted."); }
      } else {
        bindSqlExpression(ctx, table.name, c.group("(", ")").tokens); c.eat("stored") || c.eat("virtual");
        warn(ctx, setting, "Generated column expression omitted; only its declared type is retained.");
      }
    } else if (c.eat("collate")) {
      nameParts(c, true); warn(ctx, setting, "Column COLLATE clause omitted; collation is unsupported.");
    } else fail(setting, `Unexpected '${setting.raw}' after column '${name}'. Expected a constraint or comma.`);
  }
  addColumn(table, col, at);
}

function sqlCreateTable(ctx, c, at) {
  if (c.eat("if")) { c.expect("not"); c.expect("exists"); }
  const table = addTable(ctx, tableName(nameParts(c, true), at), at);
  c.expect("(");
  if (!c.is(")")) {
    do {
      const item = c.until([",", ")", ";"]);
      if (item.done) fail(c.peek(), "Expected a column or table constraint.");
      const exclusion = item.is("exclude") && ["using", "("].includes(item.peek(1).key);
      if (item.is("exclude") ? exclusion : tableConstraints.includes(item.peek().key)) sqlTableConstraint(ctx, item, table.name);
      else sqlColumn(ctx, item, table);
    } while (c.eat(","));
  }
  c.expect(")");
  if (c.eat("inherits")) {
    const clause = c.peek(-1);
    const parents = [], list = c.group("(", ")");
    do {
      const at = list.peek();
      parents.push({ name: tableName(nameParts(list, true), at).name, at });
    } while (list.eat(","));
    list.finish();
    ctx.sql.parents.set(table, parents);
    warn(ctx, clause, "Table inheritance omitted from the diagram; inherited columns are available to CHECK expressions.");
  }
  if (["partition", "with", "tablespace", "using", "on"].includes(c.peek().key)) {
    warn(ctx, c.peek(), "Table storage, partitioning or inheritance clause omitted.");
    opaqueUses(ctx, table.name, c.until([";"]).tokens);
  }
}

function sqlAlter(ctx, c, at) {
  c.expect("table");
  if (c.eat("if")) c.expect("exists");
  c.eat("only");
  const { name } = tableName(nameParts(c, true), at);
  do {
    const action = c.until([",", ";"]);
    if (action.eat("add")) {
      if (tableConstraints.includes(action.peek().key)) sqlTableConstraint(ctx, action, name);
      else {
        action.eat("column");
        const optional = action.eat("if");
        if (optional) { action.expect("not"); action.expect("exists"); }
        const table = findTable(ctx, name, at);
        const existing = action.peek();
        if (optional && ["identifier", "word"].includes(existing.kind) &&
            table.columns.some(col => col.name === sourceName(existing, "postgres"))) {
          bindColumn(ctx, name, existing);
          opaqueUses(ctx, name, action.tokens.slice(action.i + 1));
          continue;
        }
        sqlColumn(ctx, action, table);
      }
    } else if (action.eat("alter")) {
      action.eat("column");
      const field = action.peek(), colName = action.name(true);
      bindColumn(ctx, name, field);
      const col = findColumn(findTable(ctx, name, at), colName, field);
      const option = action.peek();
      const set = action.eat("set"), drop = !set && action.eat("drop");
      if ((set || drop) && action.eat("not")) { action.expect("null"); col.notNull = set || col.pk; }
      else if ((set || drop) && action.eat("default")) col.defaultVal = set ? sqlDefault(ctx, action, col.type) : null;
      else {
        opaqueUses(ctx, name, action.tokens.slice(action.i));
        warn(ctx, option, "ALTER COLUMN option omitted because it is outside the portable column schema."); continue;
      }
      action.finish();
    } else {
      opaqueUses(ctx, name, action.tokens);
      warn(ctx, action.peek(), "ALTER TABLE action omitted because it is outside the portable table schema.");
    }
  } while (c.eat(","));
}

function sqlIndex(ctx, c, at, unique) {
  c.expect("index"); c.eat("concurrently");
  if (c.eat("if")) { c.expect("not"); c.expect("exists"); }
  if (!c.is("on")) c.name(true);
  c.expect("on"); c.eat("only");
  const table = tableName(nameParts(c, true), at);
  const method = c.eat("using") ? c.name(true) : "btree";
  const fields = c.group("(", ")");
  const options = c.until([";"]);
  const predicate = options.tokens.find(t => t.key === "where");
  // Only simple index keys and the scoped WHERE expression are unambiguous.
  if (ctx.edit) {
    const keys = new Cursor(fields.tokens);
    while (!keys.done) {
      const item = keys.until([","]);
      if (item.tokens.length === 1 && ["word", "identifier"].includes(item.peek().kind)) bindColumn(ctx, table.name, item.peek());
      else bindSqlExpression(ctx, table.name, item.tokens);
      keys.eat(",");
    }
    const where = predicate ? options.tokens.indexOf(predicate) : options.tokens.length;
    opaqueUses(ctx, table.name, options.tokens.slice(0, where));
    bindSqlExpression(ctx, table.name, options.tokens.slice(where + 1));
  }
  if (predicate) warn(ctx, predicate, "Partial index omitted because its WHERE predicate is unsupported.");
  else if (unique && method === "btree" && options.done && fields.tokens.length === 1 &&
      ["word", "identifier"].includes(fields.peek().kind)) {
    ctx.keys.push({ tableName: table.name, colName: fields.name(true), key: "unique", at });
  } else warn(ctx, at, "Index omitted because only plain single-column UNIQUE indexes can be represented.");
}

// Build SQL name scopes separately from the portable diagram's local columns.
// A local declaration shadows its ancestors. A diamond keeps one declaring owner.
function sqlColumnScopes(ctx) {
  const scopes = new Map(), visiting = new Set();
  function visit(table, at) {
    if (scopes.has(table)) return scopes.get(table);
    if (visiting.has(table)) fail(at, `Circular inheritance involving '${table.name}'.`, "42P17");
    visiting.add(table);
    const scope = new Map();
    for (const parent of ctx.sql.parents.get(table) ?? []) {
      const inherited = visit(findTable(ctx, parent.name, parent.at), parent.at);
      for (const [name, entry] of inherited) {
        const existing = scope.get(name);
        if (existing && existing.col.type !== entry.col.type) {
          fail(parent.at, `Inherited column '${table.name}.${name}' has conflicting types.`, "42804");
        }
        scope.set(name, existing ? { col: entry.col, owners: new Set([...existing.owners, ...entry.owners]) } : entry);
      }
    }
    for (const col of table.columns) {
      const inherited = scope.get(col.name);
      if (inherited && inherited.col.type !== col.type) {
        fail(at, `Column '${table.name}.${col.name}' has a different type from its inherited definition.`, "42804");
      }
      scope.set(col.name, inherited ? { col, owners: new Set([...inherited.owners, table]) } : { col, owners: new Set([table]) });
    }
    visiting.delete(table);
    scopes.set(table, scope);
    return scope;
  }
  for (const table of ctx.tables.values()) visit(table, { line: table.line, column: 1 });
  return scopes;
}

function finishSql(ctx) {
  const { primaryKeys, compositeRefs, checks } = ctx.sql;
  const primary = new Map();
  for (const { table, columns, at } of primaryKeys) {
    const owner = findTable(ctx, table, at);
    if (primary.has(owner)) fail(at, `Table '${table}' may declare only one PRIMARY KEY.`, "42P16");
    primary.set(owner, columns);
  }
  if (!checks.length && !compositeRefs.length && !ctx.sql.parents.size && !ctx.edit) return;
  const scopes = ctx.sql.scopes = sqlColumnScopes(ctx);
  function columnIn(table, name, at) {
    const entry = scopes.get(table).get(name);
    if (!entry) fail(at, `Unknown column '${table.name}.${name}'.`, "42703");
    return entry.col;
  }
  for (const { table, body, at } of checks) {
    const owner = findTable(ctx, table, at);
    const type = sqlExpression(ctx, body, (parts, token) => {
      const qualifier = parts.slice(0, -1).join(".");
      if (parts.length > 1 && qualifier !== physicalName(owner) && resolveTable(ctx, qualifier) !== owner) {
        fail(token, `CHECK on '${table}' cannot reference '${qualifier}'.`, "42P01");
      }
      const col = columnIn(owner, parts.at(-1), token);
      bindColumn(ctx, table, token);
      return sqlTypeFamily(col.type);
    });
    body.finish();
    if (nonBoolean(type)) {
      fail(at, `CHECK on '${table}' requires a boolean expression.`, "42804");
    }
  }
  for (const ref of compositeRefs) {
    const from = findTable(ctx, ref.from, ref.at), to = findTable(ctx, ref.to, ref.at);
    const targets = ref.targets[0] === null ? primary.get(to) ?? [] : ref.targets;
    if (ref.columns.length !== targets.length) fail(ref.at, "Foreign key column counts do not match.", "42830");
    ref.columns.forEach((name, index) => {
      checkSqlForeignTypes(from, columnIn(from, name, ref.at), to, columnIn(to, targets[index], ref.at), ref.at);
    });
  }
  if (ctx.edit) {
    const { oldName, newName, table } = ctx.edit;
    const target = ctx.tables.get(table), key = pgNameKey(newName);
    for (const [owner, scope] of scopes) {
      const origins = scope.get(oldName)?.owners;
      if (!origins?.has(target)) continue;
      const at = { line: owner.line, column: 1 };
      if (key !== oldName && scope.has(key)) fail(at, `Column '${owner.name}.${key}' already exists.`, "42701");
      if (origins.size > 1) fail(at, `Cannot safely rename '${owner.name}.${oldName}' inherited from multiple declarations.`, null);
    }
  }
}

function parsePostgres(ctx, c) {
  ctx.sql = { parents: new Map(), primaryKeys: [], checks: [], compositeRefs: [] };
  while (!c.done) {
    if (c.eat(";")) continue;
    const at = c.peek();
    if (c.eat("create")) {
      const replace = c.eat("or");
      if (replace) c.expect("replace");
      if (replace && !["view", "function", "procedure", "trigger", "constraint"].includes(c.peek().key)) {
        fail(at, `CREATE OR REPLACE ${c.peek().raw.toUpperCase()} is not valid PostgreSQL syntax.`);
      }
      const temp = c.eat("temp") || c.eat("temporary");
      if (temp) {
        c.expect("table");
        warn(ctx, at, "Temporary table lifecycle is not modeled; its columns and constraints are retained.");
        sqlCreateTable(ctx, c, at);
      } else if (c.eat("table")) sqlCreateTable(ctx, c, at);
      else if (c.is("unique") || c.is("index")) sqlIndex(ctx, c, at, c.eat("unique"));
      else {
        if (c.eat("constraint") && !c.is("trigger")) fail(c.peek(), "Expected CONSTRAINT TRIGGER.");
        const kind = c.peek();
        if (!["trigger", "function", "procedure", "view", "materialized", "schema", "type", "extension", "sequence", "policy"].includes(kind.key)) {
          fail(kind, "Expected TABLE or a recognized CREATE object.");
        }
        opaqueUses(ctx, null, c.until([";"]).tokens, ["function", "procedure"].includes(kind.key));
        warn(ctx, at, `CREATE ${kind.raw.toUpperCase()} omitted because this object is outside the portable table schema.`);
      }
    } else if (c.eat("alter")) sqlAlter(ctx, c, at);
    else if (["comment", "set", "begin", "commit", "grant", "revoke", "drop", "insert", "update", "delete", "select"].includes(at.key)) {
      const statement = c.until([";"]);
      if (statement.eat("comment") && statement.eat("on") && statement.eat("column")) {
        const parts = nameParts(statement, true);
        bindColumn(ctx, parts.slice(0, -1).join("."), statement.peek(-1));
      } else if (!["comment", "set", "begin", "commit"].includes(at.key)) opaqueUses(ctx, null, statement.tokens);
      warn(ctx, at, `${at.raw.toUpperCase()} statement ignored; only schema declarations are read.`);
    } else fail(at, "Expected CREATE TABLE or ALTER TABLE.");
    if (!c.done) c.expect(";");
  }
  finishSql(ctx);
}

function dbEndpoint(ctx, c) {
  const at = c.peek(), parts = nameParts(c);
  if (parts.length < 2 || parts.length > 3) fail(at, "Expected table.column or schema.table.column.");
  const table = parts.slice(0, -1).join(".");
  bindColumn(ctx, table, c.peek(-1));
  return [table, parts.at(-1)];
}

function dbRef(ctx, c, at, local) {
  const left = local ?? dbEndpoint(ctx, c);
  const op = c.take();
  if (![">", "<", "-", "<>"].includes(op.key)) fail(op, "Expected a DBML relationship operator.");
  const right = dbEndpoint(ctx, c);
  // from is the FK owner. A standalone '-' owns its right endpoint; inline
  // '-' owns the annotated column. '<>' has no FK and keeps written order.
  const reverse = op.key === "<" || (op.key === "-" && !local);
  const [from, to] = reverse ? [right, left] : [left, right];
  addRef(ctx, ...from, ...to, at, op.key);
  if (c.is("[")) {
    const options = c.peek(); c.group("[", "]");
    warn(ctx, options, "Ref options omitted; referential actions and diagram styling are unsupported.");
  }
}

function dbDefault(c) {
  const at = c.peek();
  if (at.kind === "string") return sqlString(c.take().value);
  if (at.kind === "expression") return c.take().value;
  const sign = c.eat("-") ? "-" : c.eat("+") ? "+" : "";
  if (c.peek().kind === "number") return sign + c.take().value;
  if (!sign && ["true", "false", "null"].includes(at.key)) return c.take().key;
  fail(at, "Expected a literal default or a backtick-quoted database expression.");
}

function dbColumn(ctx, c, table) {
  const at = c.peek(), name = c.name();
  bindColumn(ctx, table.name, at);
  const { type, serial } = readType(ctx, c);
  const col = newColumn(name, type);
  if (serial) { col.defaultVal = autoDefault; col.notNull = true; }
  if (c.is("[")) {
    const settings = c.group("[", "]");
    while (!settings.done) {
      const setting = settings.until([","]);
      const s = setting.peek();
      if (setting.eat("pk")) col.pk = true;
      else if (setting.eat("primary")) { setting.expect("key"); col.pk = true; }
      else if (setting.eat("not")) { setting.expect("null"); col.notNull = true; }
      else if (setting.eat("null")) col.notNull = false;
      else if (setting.eat("unique")) col.unique = true;
      else if (setting.eat("increment")) { col.defaultVal = autoDefault; col.notNull = true; }
      else if (setting.eat("default")) {
        if (col.defaultVal !== null) fail(s, `Duplicate DEFAULT for column '${name}'.`);
        setting.expect(":"); col.defaultVal = dbDefault(setting);
      }
      else if (setting.eat("ref")) { setting.expect(":"); dbRef(ctx, setting, s, [table.name, name]); }
      else if (["note", "check"].includes(s.key)) {
        setting.take(); setting.expect(":");
        if (setting.done) fail(s, "Expected a setting value.");
        if (s.key === "check") opaqueUses(ctx, table.name, setting.tokens.slice(setting.i));
        warn(ctx, s, `DBML ${s.raw.toUpperCase()} omitted; this setting has no portable column representation.`);
        setting.until([]);
      } else fail(s, "Unrecognized DBML column setting.");
      setting.finish();
      if (!settings.done) settings.expect(",");
    }
  }
  c.finish();
  addColumn(table, col, at);
}

function dbIndexes(ctx, c, table) {
  c.expect("{");
  while (!c.done && !c.is("}")) {
    const item = c.until(["}", ";"], true), at = item.peek();
    const columns = item.until(["["]).tokens;
    for (const token of columns) {
      if (["word", "identifier"].includes(token.kind)) bindColumn(ctx, table.name, token);
      else if (token.kind === "expression") opaqueUses(ctx, table.name, [token]);
    }
    const settings = item.is("[") ? item.group("[", "]") : new Cursor([]);
    const key = settings.tokens.some(t => t.key === "pk") ? "pk" : settings.tokens.some(t => t.key === "unique") ? "unique" : null;
    if (columns.length === 1 && ["word", "identifier"].includes(columns[0].kind) && key) {
      ctx.keys.push({ tableName: table.name, colName: columns[0].value, key, at });
      if (settings.tokens.length > 1) warn(ctx, at, "Additional index settings omitted; only the column key is retained.");
    } else warn(ctx, at, "Index omitted; composite keys, expression indexes and non-unique indexes are unsupported.");
    item.finish(); c.eat(";");
  }
  c.expect("}");
}

function dbTable(ctx, c, at) {
  const table = addTable(ctx, tableName(nameParts(c), at), at);
  if (c.eat("as")) ctx.aliases.set(c.name(), table.name);
  if (c.is("[")) { warn(ctx, c.peek(), "Table display settings omitted."); c.group("[", "]"); }
  c.expect("{");
  while (!c.done && !c.is("}")) {
    const item = c.peek();
    if (c.is("indexes") && c.peek(1).key === "{") { c.take(); dbIndexes(ctx, c, table); }
    else if (c.is("checks") && c.peek(1).key === "{") {
      c.take(); opaqueUses(ctx, table.name, c.group("{", "}").tokens);
      warn(ctx, item, "CHECK block omitted; row predicates are unsupported.");
    } else if (c.is("note") && [":", "{"].includes(c.peek(1).key)) {
      c.until(["}", ";"], true); warn(ctx, item, "Table note omitted; annotations are unsupported.");
    } else dbColumn(ctx, c.until(["}", ";"], true), table);
    c.eat(";");
  }
  c.expect("}");
}

function parseDbml(ctx, c) {
  while (!c.done) {
    const at = c.peek();
    if (c.eat("table")) dbTable(ctx, c, at);
    else if (c.eat("ref")) {
      if (!c.is(":") && !c.is("{")) c.name();
      const ref = c.eat(":") ? c.until([";"], true) : c.group("{", "}");
      if (ref.tokens.some(t => t.key === "(")) {
        opaqueUses(ctx, null, ref.tokens);
        warn(ctx, at, "Composite Ref omitted; only single-column relations can be represented.");
      }
      else { dbRef(ctx, ref, at); ref.finish(); }
    } else if (["enum", "project", "tablegroup", "tablepartial", "note"].includes(at.key)) {
      c.take();
      if (!c.is("{")) nameParts(c);
      c.group("{", "}");
      warn(ctx, at, `DBML ${at.raw} block omitted; only tables and single-column relations are supported.`);
    } else fail(at, "Expected Table or Ref.");
    c.eat(";");
  }
}

const prismaScalars = new Map(Object.entries({
  Int: "int", BigInt: "bigint", Boolean: "boolean", String: "text", Float: "double precision",
  Decimal: "decimal(65,30)", DateTime: "timestamp(3)", Json: "jsonb", Bytes: "bytea",
}));
// PostgreSQL type -> Prisma scalar and optional connector-native annotation.
const prismaTypes = new Map(Object.entries({
  smallint: ["Int", "SmallInt"], int: ["Int", "Integer"], bigint: ["BigInt", "BigInt"],
  boolean: ["Boolean", "Boolean"], text: ["String", "Text"], varchar: ["String", "VarChar"],
  char: ["String", "Char"], real: ["Float", "Real"], "double precision": ["Float", "DoublePrecision"],
  decimal: ["Decimal", "Decimal"], uuid: ["String", "Uuid"], date: ["DateTime", "Date"],
  time: ["DateTime", "Time"], timetz: ["DateTime", "Timetz"], timestamp: ["DateTime", "Timestamp"],
  timestamptz: ["DateTime", "Timestamptz"], json: ["Json", "Json"], jsonb: ["Json", "JsonB"],
  bytea: ["Bytes", "ByteA"],
}));

function prismaString(c) {
  const at = c.peek();
  if (at.kind !== "string" || !at.raw.startsWith('"')) fail(at, "Expected a double-quoted Prisma string.");
  c.take();
  return at.value;
}

function prismaDefault(ctx, c, at) {
  const value = c.until([","]); // A named map argument describes the constraint name.
  if (!c.done) warn(ctx, c.peek(), "Default constraint naming options omitted.");
  const first = value.peek();
  if (first.kind === "string") {
    const literal = prismaString(value); value.finish(); return sqlString(literal);
  }
  if (first.kind === "number" || ["-", "+"].includes(first.key)) {
    const sign = first.kind === "number" ? "" : value.take().raw;
    if (value.peek().kind !== "number") fail(value.peek(), "Expected a numeric default.");
    const result = sign + value.take().raw; value.finish(); return result;
  }
  if (["true", "false", "null"].includes(first.key)) { value.take(); value.finish(); return first.key; }
  const fn = value.name();
  if (value.is("(")) {
    const args = value.group("(", ")"); value.finish();
    if (fn === "dbgenerated" && !args.done) { const text = prismaString(args); args.finish(); return text; }
    if (fn === "autoincrement" || fn === "now") { args.finish(); return fn + "()"; }
  } else value.finish();
  warn(ctx, at, `Prisma @default(${fn}) omitted; this client or provider-specific default has no portable database expression.`);
  return null;
}

function prismaRelation(ctx, c, at) {
  const rel = { at };
  while (!c.done) {
    const arg = c.until([","]);
    if (arg.peek().kind === "string") rel.name = prismaString(arg);
    else {
      const key = arg.name(); arg.expect(":");
      if (key === "fields" || key === "references") rel[key] = nameTokensIn(arg, "[", "]");
      else if (key === "name") rel.name = prismaString(arg);
      else {
        warn(ctx, at, `Prisma @relation option '${key}' omitted; relation actions and constraint names are unsupported.`);
        arg.until([]);
      }
    }
    arg.finish();
    if (!c.done) c.expect(",");
  }
  if (Boolean(rel.fields) !== Boolean(rel.references)) fail(at, "@relation requires both fields and references.");
  return rel;
}

function prismaField(ctx, c) {
  const at = c.peek(), name = c.name(), scalarAt = c.peek(), scalar = c.name();
  const field = { name, dbName: name, scalar, at, scalarAt, pk: false, unique: false, defaultVal: null };
  if (scalar === "Unsupported") {
    const args = c.group("(", ")"); field.native = prismaString(args); args.finish();
    warn(ctx, at, "Prisma Unsupported type retained as a database type.");
  }
  field.optional = c.eat("?");
  if (c.eat("[")) { c.expect("]"); field.list = true; }
  while (!c.done) {
    const attr = c.peek();
    c.expect("@");
    const setting = c.name();
    if (c.eat(".")) {
      ctx.nativeAttributes.push({ namespace: setting, at: attr });
      const native = c.name();
      const info = [...prismaTypes].find(([, types]) => types[1] === native);
      if (!info) warn(ctx, attr, `Native type '${native}' has no portable scalar mapping.`);
      else if (info[1][0] !== scalar) fail(attr, `@${setting}.${native} requires the ${info[1][0]} scalar.`);
      field.native = info?.[0] ?? native;
      if (c.is("(")) {
        const args = c.group("(", ")"), params = [];
        do {
          if (!/^\d+$/.test(args.peek().raw)) fail(args.peek(), "Expected an integer native-type parameter.");
          params.push(args.take().raw);
        } while (args.eat(","));
        args.finish(); field.native += "(" + params.join(",") + ")";
      }
    } else if (setting === "id" || setting === "unique") {
      field[setting === "id" ? "pk" : "unique"] = true;
      if (c.is("(")) { c.group("(", ")"); warn(ctx, attr, `@${setting} options omitted; the key itself is retained.`); }
    } else if (setting === "map") {
      const args = c.group("(", ")");
      field.mapToken = args.peek(); field.dbName = prismaString(args); args.finish();
    } else if (setting === "default") {
      if (field.hasDefault) fail(attr, `Duplicate @default for field '${name}'.`);
      field.hasDefault = true; field.defaultVal = prismaDefault(ctx, c.group("(", ")"), attr);
    } else if (setting === "relation") field.relation = prismaRelation(ctx, c.group("(", ")"), attr);
    else if (["updatedAt", "ignore"].includes(setting)) warn(ctx, attr, `Prisma @${setting} omitted; it controls client behavior.`);
    else fail(attr, `Unknown Prisma field attribute '@${setting}'.`);
  }
  field.end = c.peek(-1).end;
  return field;
}

function prismaIndexFields(args) {
  let list, options = false;
  while (!args.done) {
    const arg = args.until([","]);
    if (arg.eat("fields")) arg.expect(":");
    if (arg.is("[")) {
      if (list) fail(arg.peek(), "Duplicate index field list.");
      list = arg.group("[", "]"); arg.finish();
    } else options = true;
    if (!args.done) args.expect(",");
  }
  if (!list) fail(args.end, "Expected an index field list.");
  const fields = [];
  do {
    fields.push(list.peek());
    nameParts(list); // Only the root of a field path belongs to this model.
    if (list.is("(")) list.group("(", ")");
  } while (list.eat(","));
  list.finish();
  return { fields, options };
}

function prismaModelAttribute(ctx, c, model) {
  const at = c.peek();
  c.expect("@@");
  const name = c.name();
  if (name === "map" || name === "schema") {
    const args = c.group("(", ")");
    model[name === "map" ? "dbName" : "schema"] = prismaString(args); args.finish();
  } else if (["id", "unique", "index", "fulltext"].includes(name)) {
    const args = c.group("(", ")");
    const { fields, options } = prismaIndexFields(args);
    if (ctx.edit) model.uses.push(...fields);
    if (name === "index" || name === "fulltext") warn(ctx, at, `Prisma @@${name} omitted; only individual keys are modeled.`);
    else {
      if (fields.length === 1) model.keys.push({ key: name === "id" ? "pk" : "unique", field: fields[0].value, at });
      else warn(ctx, at, `Composite @@${name} omitted; a group key cannot be assigned to individual columns.`);
      if (options) warn(ctx, at, `@@${name} naming and index options omitted.`);
    }
  } else if (name === "ignore") {
    warn(ctx, at, `Prisma @@${name} omitted; this attribute is outside the portable table schema.`);
  } else fail(at, `Unknown Prisma model attribute '@@${name}'.`);
  c.finish();
}

function parsePrisma(ctx, c) {
  const models = new Map(), enums = new Set();
  const datasources = new Set();
  ctx.nativeAttributes = [];
  while (!c.done) {
    const at = c.peek();
    if (!c.eat("model")) {
      if (!["datasource", "generator", "enum", "view", "type"].includes(at.key)) fail(at, "Expected a Prisma model declaration.");
      c.take(); const name = c.name(); c.group("{", "}");
      if (at.key === "enum") enums.add(name);
      if (at.key === "datasource") datasources.add(name);
      if (!["datasource", "generator"].includes(at.key)) warn(ctx, at, `Prisma ${at.raw} definition omitted; only models are portable.`);
      continue;
    }
    const name = c.name();
    if (models.has(name)) fail(at, `Duplicate model '${name}'.`);
    const model = { name, dbName: name, fields: new Map(), keys: [], uses: [], at };
    models.set(name, model);
    c.expect("{");
    while (!c.done && !c.is("}")) {
      const item = c.until(["}"], true);
      if (item.is("@@")) prismaModelAttribute(ctx, item, model);
      else {
        const field = prismaField(ctx, item);
        if (model.fields.has(field.name)) fail(field.at, `Duplicate field '${field.name}'.`);
        model.fields.set(field.name, field);
      }
    }
    c.expect("}");
  }
  if (!datasources.size) datasources.add("db"); // Model-only snippets use the conventional connector name.
  for (const { namespace, at } of ctx.nativeAttributes) {
    if (!datasources.has(namespace)) fail(at, `Unknown Prisma datasource '@${namespace}'.`);
  }
  for (const model of models.values()) {
    const parts = model.schema ? [model.schema, model.dbName] : [model.dbName];
    model.table = addTable(ctx, tableName(parts, model.at), model.at);
    for (const field of model.fields.values()) {
      if (models.has(field.scalar)) continue; // Relation fields are navigational, never SQL columns.
      let type = field.native ?? prismaScalars.get(field.scalar);
      if (!type && enums.has(field.scalar)) type = pgIdentifier(field.scalar);
      if (!type) fail(field.scalarAt, `Unknown Prisma type or model '${field.scalar}'.`);
      if (field.relation) fail(field.at, "A relation field must name a model.");
      if (field.list) {
        type += "[]";
        warn(ctx, field.at, "Scalar list retained as a database array; portable array semantics are unsupported.");
      }
      const col = newColumn(field.dbName, type);
      Object.assign(col, { pk: field.pk, notNull: !field.optional, unique: field.unique, defaultVal: field.defaultVal });
      addColumn(model.table, col, field.at);
    }
    for (const { key, field, at } of model.keys) {
      ctx.keys.push({ tableName: model.table.name, colName: model.fields.get(field)?.dbName ?? field, key, at });
    }
  }
  for (const model of models.values()) {
    for (const field of model.fields.values()) {
      const target = models.get(field.scalar);
      if (!target) continue;
      const rel = field.relation;
      if (!rel?.fields) {
        if (field.list && [...target.fields.values()].some(f => f !== field && f.list &&
            f.scalar === model.name && !f.relation?.fields && f.relation?.name === rel?.name)) {
          warn(ctx, field.at, "Implicit many-to-many relation omitted; use an explicit join model.");
        }
        continue;
      }
      if (ctx.edit) {
        model.uses.push(...rel.fields);
        target.uses.push(...rel.references);
      }
      if (rel.fields.length !== 1 || rel.references.length !== 1) {
        warn(ctx, rel.at, "Composite @relation omitted; only single-column relations can be represented.");
        continue;
      }
      const from = model.fields.get(rel.fields[0].value), to = target.fields.get(rel.references[0].value);
      if (!from || !to) fail(rel.at, "Unknown scalar field in @relation fields or references.");
      addRef(ctx, model.table.name, from.dbName, target.table.name, to.dbName, rel.at);
    }
  }
  if (ctx.edit) {
    for (const model of models.values()) {
      if (model.table.name !== ctx.edit.table) continue;
      const field = [...model.fields.values()].find(f => !models.has(f.scalar) && f.dbName === ctx.edit.oldName);
      if (!field) continue;
      const { newName, patches } = ctx.edit;
      if (field.mapToken) {
        patches.set(field.mapToken.start, { end: field.mapToken.end, text: JSON.stringify(newName) });
      } else if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(newName) || model.fields.has(newName)) {
        // The database name cannot serve as a free Prisma field identifier.
        patches.set(field.end, { end: field.end, text: ` @map(${JSON.stringify(newName)})` });
      } else {
        for (const token of [field.at, ...model.uses.filter(t => t.value === field.name)]) {
          patches.set(token.start, { end: token.end, text: newName });
        }
      }
    }
  }
}

function readSchema(code, format, edit) {
  try {
    const origin = { line: 1, column: 1 };
    if (typeof code !== "string") fail(origin, "Expected schema source text.");
    const readers = { postgres: parsePostgres, dbml: parseDbml, prisma: parsePrisma };
    if (!Object.hasOwn(readers, format)) fail(origin, "Expected postgres, dbml or prisma format.");
    const cursor = tokenize(code, format);
    const ctx = { code, format, edit, lines: code.split(/\r\n|[\r\n]/), tables: new Map(), aliases: new Map(), keys: [], pendingRefs: [], warnings: [] };
    readers[format](ctx, cursor);
    const ast = finishAst(ctx);
    if (edit) {
      for (const { table, token, uncertain } of edit.uses) {
        if (table !== null) {
          const owner = resolveTable(ctx, table);
          if (owner?.name !== edit.table &&
              !ctx.sql?.scopes.get(owner)?.get(edit.oldName)?.owners.has(ctx.tables.get(edit.table))) continue;
        }
        if (uncertain) fail(token, `Cannot safely rename '${edit.oldName}' inside this expression or statement.`, null);
        let text;
        if (format === "postgres") text = token.kind === "identifier" ? pgQuoted(edit.newName) : pgIdentifier(edit.newName);
        else text = token.kind === "identifier" ? JSON.stringify(edit.newName) : dbIdentifier(edit.newName);
        edit.patches.set(token.start, { end: token.end, text });
      }
    }
    ctx.warnings.sort((a, b) => a.line - b.line);
    return { ok: true, ast, warnings: ctx.warnings };
  } catch (error) {
    if (!(error instanceof SchemaError)) throw error;
    if (format === "postgres" && error.code !== null && error.message !== noTables) {
      error.location.code = error.code ?? "42601";
      error.location.message += ` (SQLSTATE ${error.location.code})`;
    }
    return { ok: false, error: error.location, warnings: [] };
  }
}

export function parseSchema(code, format) {
  return readSchema(code, format, null);
}

// PostgreSQL 17 kwlist.h, RESERVED_KEYWORD and TYPE_FUNC_NAME_KEYWORD
// (restricted as table/column identifiers). Also quote BETWEEN in every position.
const pgReserved = new Set(`all analyse analyze and any array as asc asymmetric authorization between binary both
case cast check collate collation column concurrently constraint create cross current_catalog current_date current_role
current_schema current_time current_timestamp current_user default deferrable desc distinct do else end except false
fetch for foreign freeze from full grant group having ilike in initially inner intersect into is isnull join lateral
leading left like limit localtime localtimestamp natural not notnull null offset on only or order outer overlaps placing
primary references returning right select session_user similar some symmetric system_user table tablesample then to
trailing true union unique user using variadic verbose when where window with`.split(/\s+/));
function pgCheckName(token) {
  // BETWEEN is a ColId in PostgreSQL. The serializer also quotes it for portability.
  if (pgReserved.has(token.key) && token.key !== "between") {
    fail(token, `Reserved keyword '${token.raw}' must be double-quoted as an identifier.`, "42601");
  }
}
const pgQuoted = name => '"' + name.replaceAll('"', '""') + '"';
const pgIdentifier = name => /^[a-z_][a-z0-9_]*$/.test(name) && !pgReserved.has(name) ? name : pgQuoted(name);
const dbIdentifier = name => /^[A-Za-z_]\w*$/.test(name) ? name : JSON.stringify(name);

function physicalName(table) {
  return table.schema ? table.name.slice(table.schema.length + 1) : table.name;
}

function qualified(table, quote) {
  return (table.schema ? quote(table.schema) + "." : "") + quote(physicalName(table));
}

function serializePostgres(ast) {
  const names = new Map(ast.tables.map(t => [t.name, qualified(t, pgIdentifier)]));
  const statements = ast.tables.map(table => {
    const columns = table.columns.map(col => {
      const parts = [pgIdentifier(col.name), col.type];
      if (col.defaultVal === autoDefault) parts.push("GENERATED BY DEFAULT AS IDENTITY");
      if (col.pk) parts.push("PRIMARY KEY");
      else if (col.notNull) parts.push("NOT NULL");
      if (col.unique) parts.push("UNIQUE");
      if (col.defaultVal != null && col.defaultVal !== autoDefault) parts.push("DEFAULT", col.defaultVal);
      return "  " + parts.join(" ");
    });
    return `CREATE TABLE ${names.get(table.name)} (\n${columns.join(",\n")}\n);`;
  });
  // All target tables must exist before applying foreign keys, including cycles.
  for (const ref of ast.refs) {
    statements.push(`ALTER TABLE ${names.get(ref.fromTable)} ADD FOREIGN KEY (${pgIdentifier(ref.fromCol)}) REFERENCES ${names.get(ref.toTable)} (${pgIdentifier(ref.toCol)});`);
  }
  return statements.join("\n\n") + "\n";
}

const numberLiteral = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const isSqlString = value => /^'(?:[^']|'')*'$/s.test(value);
const unquoteSql = value => value.slice(1, -1).replaceAll("''", "'");
function dbQuote(value, delimiter) {
  return delimiter + value.replaceAll("\\", "\\\\").replaceAll(delimiter, "\\" + delimiter)
    .replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t") + delimiter;
}

function dbDefaultText(value) {
  if (isSqlString(value)) return dbQuote(unquoteSql(value), "'");
  if (numberLiteral.test(value) || /^(true|false|null)$/.test(value)) return value;
  return dbQuote(value, "`");
}

function dbTypeText(type) {
  if (type.includes('"')) return type.replace(/"((?:[^"]|"")*)"/g, (_, name) => JSON.stringify(name.replaceAll('""', '"')));
  const base = type.replace(/(?:\[\])+$/, "");
  return (/\s/.test(base) ? JSON.stringify(base) : base) + type.slice(base.length);
}

function serializeDbml(ast) {
  const names = new Map(ast.tables.map(t => [t.name, qualified(t, dbIdentifier)]));
  const blocks = ast.tables.map(table => {
    const fields = table.columns.map(col => {
      const settings = [];
      if (col.pk) settings.push("pk");
      else if (col.notNull) settings.push("not null");
      if (col.unique) settings.push("unique");
      if (col.defaultVal === autoDefault) settings.push("increment");
      else if (col.defaultVal != null) settings.push("default: " + dbDefaultText(col.defaultVal));
      const type = dbTypeText(col.type);
      return "  " + dbIdentifier(col.name) + " " + type + (settings.length ? " [" + settings.join(", ") + "]" : "");
    });
    return `Table ${names.get(table.name)} {\n${fields.join("\n")}\n}`;
  });
  const refs = ast.refs.map(r => {
    const from = names.get(r.fromTable) + "." + dbIdentifier(r.fromCol);
    const to = names.get(r.toTable) + "." + dbIdentifier(r.toCol);
    const op = r.relation ?? ">";
    return op === "<" || op === "-" ? `Ref: ${to} ${op} ${from}` : `Ref: ${from} ${op} ${to}`;
  });
  if (refs.length) blocks.push(refs.join("\n"));
  return blocks.join("\n\n") + "\n";
}

const prismaReservedModels = new Set([...prismaScalars.keys(), ...`PrismaClient Prisma Unsupported
  model type enum datasource generator view async await break case catch class const continue debugger
  default delete do else export extends false finally for function if implements import in instanceof
  interface let new null package private protected public return static super switch this throw true
  try typeof using var void while with yield`.split(/\s+/)]);

function prismaName(physical, used, model = false) {
  let base = physical.replace(/[^A-Za-z0-9_]/g, "_");
  if (!/^[A-Za-z]/.test(base)) base = "db_" + base;
  if (model && prismaReservedModels.has(base)) base += "Model";
  let name = base, n = 2;
  while (used.has(name)) name = base + "_" + n++;
  used.add(name);
  return name;
}

function prismaFieldType(type) {
  let params = type.match(/\(\d+(?:,\d+)?\)$/)?.[0] ?? "";
  const base = type.slice(0, type.length - params.length);
  const info = prismaTypes.get(base);
  if (info) {
    if (base === "decimal" && params) {
      const [precision, scale = 0] = params.slice(1, -1).split(",").map(Number);
      if (precision >= 1 && precision <= 1000 && scale <= precision) params = `(${precision},${scale})`;
      else return { scalar: `Unsupported(${JSON.stringify(type)})` };
    }
    const [scalar, native] = info;
    return { scalar, supported: true, native: prismaScalars.get(scalar) === type ? null : "@db." + native + params };
  }
  return { scalar: `Unsupported(${JSON.stringify(type)})` };
}

function prismaDefaultText(col, scalar) {
  const value = col.defaultVal;
  if (value === autoDefault || value === "now()") return value;
  if (isSqlString(value) && scalar === "String") return JSON.stringify(unquoteSql(value));
  if (numberLiteral.test(value) && ["Int", "BigInt", "Decimal", "Float"].includes(scalar)) return value;
  if (/^(true|false)$/.test(value) && scalar === "Boolean") return value;
  return "dbgenerated(" + JSON.stringify(value) + ")";
}

function serializePrisma(ast) {
  const takenModels = new Set();
  const models = new Map();
  for (const table of ast.tables) {
    const name = prismaName(physicalName(table), takenModels, true);
    const taken = new Set(), fields = new Map(), rows = [];
    for (const col of table.columns) {
      const field = prismaName(col.name, taken);
      fields.set(col.name, field);
      const { scalar, native } = prismaFieldType(col.type);
      const parts = [field, scalar + (col.notNull ? "" : "?")];
      if (col.pk) parts.push("@id");
      if (col.unique) parts.push("@unique");
      if (col.defaultVal != null) parts.push(`@default(${prismaDefaultText(col, scalar)})`);
      if (native) parts.push(native);
      if (field !== col.name) parts.push(`@map(${JSON.stringify(col.name)})`);
      rows.push("  " + parts.join(" "));
    }
    models.set(table.name, { name, table, taken, fields, rows });
  }
  for (const [i, ref] of ast.refs.entries()) {
    const from = models.get(ref.fromTable), to = models.get(ref.toTable);
    const source = from.table.columns.find(c => c.name === ref.fromCol);
    const fk = from.fields.get(ref.fromCol), pk = to.fields.get(ref.toCol);
    const name = JSON.stringify("FK_" + (i + 1));
    const owner = prismaName("rel_" + fk, from.taken);
    const inverse = prismaName(from.name + "_" + fk + "_back", to.taken);
    from.rows.push(`  ${owner} ${to.name}${source.notNull ? "" : "?"} @relation(${name}, fields: [${fk}], references: [${pk}])`);
    to.rows.push(`  ${inverse} ${from.name}${source.pk || source.unique ? "?" : "[]"} @relation(${name})`);
  }
  return [...models.values()].map(({ name, table, rows }) => {
    if (name !== physicalName(table)) rows.push(`  @@map(${JSON.stringify(physicalName(table))})`);
    if (table.schema) rows.push(`  @@schema(${JSON.stringify(table.schema)})`);
    return `model ${name} {\n${rows.join("\n")}\n}`;
  }).join("\n\n") + "\n";
}

export function validateTargetFormat(ast, targetFormat) {
  const errors = [];
  if (!["postgres", "dbml", "prisma"].includes(targetFormat)) {
    errors.push({ message: "Expected postgres, dbml or prisma target format." });
  }
  if (!ast.tables.length) errors.push({ message: noTables });
  if (targetFormat === "prisma") {
    for (const table of ast.tables) {
      let identified = false;
      const unsupportedKeys = [];
      for (const col of table.columns) {
        if (!col.pk && !col.unique) continue;
        const field = prismaFieldType(col.type);
        if (!field.supported) unsupportedKeys.push(`'${table.name}.${col.name}' (${field.scalar})`);
        else if (col.pk || col.notNull) identified = true;
      }
      const reasons = [];
      if (!identified) reasons.push(`Prisma requires at least one @id or non-null @unique field of a supported type on table '${table.name}'.`);
      if (unsupportedKeys.length) reasons.push(`Cannot preserve @id or @unique on ${unsupportedKeys.join(", ")}.`);
      if (reasons.length) {
        errors.push({ table: table.name, message: reasons.join(" ") });
      }
    }
    const tableMap = new Map(ast.tables.map(t => [t.name, t]));
    for (const r of ast.refs) {
      if (r.relation === "<>") continue;
      const ft = tableMap.get(r.fromTable), tt = tableMap.get(r.toTable);
      const fc = ft?.columns.find(c => c.name === r.fromCol);
      const tc = tt?.columns.find(c => c.name === r.toCol);
      if (!fc || !tc) continue;
      const ff = prismaFieldType(fc.type), tf = prismaFieldType(tc.type);
      if (!ff.supported || !tf.supported || ff.scalar !== tf.scalar) {
        errors.push({
          table: r.fromTable,
          message: `Prisma requires identical scalar types on relation '${r.fromTable}.${r.fromCol}' (${ff.scalar}) -> '${r.toTable}.${r.toCol}' (${tf.scalar}).`,
        });
      }
    }
  }
  if (targetFormat !== "dbml") {
    for (const r of ast.refs) {
      if (r.relation === "<>") errors.push({ table: r.fromTable, message: `Many-to-many Ref '${r.fromTable}.${r.fromCol} <> ${r.toTable}.${r.toCol}' requires an explicit join table for conversion to ${targetFormat}.` });
    }
  }
  return { ok: errors.length === 0, errors };
}

export function serializeSchema(ast, targetFormat) {
  const check = validateTargetFormat(ast, targetFormat);
  if (!check.ok) throw new RangeError(check.errors.map(e => e.message).join("\n"));
  switch (targetFormat) {
    case "postgres": return serializePostgres(ast);
    case "dbml": return serializeDbml(ast);
    case "prisma": return serializePrisma(ast);
    default: throw new RangeError("Expected postgres, dbml or prisma target format.");
  }
}

const invalidColumnName = "Enter a non-empty column name without control characters.";
const validColumnName = name => typeof name === "string" && name.trim() && !/[\u0000-\u001f]/.test(name);

export function renameColumnInAst(ast, tableName, oldColName, newColName) {
  const table = ast.tables.find(t => t.name === tableName);
  if (!table?.columns.some(c => c.name === oldColName)) throw new RangeError("Column to rename does not exist.");
  if (!validColumnName(newColName)) throw new TypeError(invalidColumnName);
  if (oldColName !== newColName && table.columns.some(c => c.name === newColName)) throw new RangeError("Column name already exists.");
  function renamed(table, column) {
    return table === tableName && column === oldColName ? newColName : column;
  }
  return {
    ...ast,
    tables: ast.tables.map(t => ({
      ...t, columns: t.columns.map(c => ({
        ...c, name: renamed(t.name, c.name),
        ref: c.ref ? { ...c.ref, column: renamed(c.ref.table, c.ref.column) } : null,
      })),
    })),
    refs: ast.refs.map(r => ({
      ...r, fromCol: renamed(r.fromTable, r.fromCol), toCol: renamed(r.toTable, r.toCol),
    })),
  };
}

export function renameColumnInSource(code, format, tableName, oldColName, newColName) {
  if (typeof oldColName !== "string") return { ok: false, error: { message: "Column to rename does not exist." } };
  if (!validColumnName(newColName)) return { ok: false, error: { message: invalidColumnName } };
  if (format === "postgres") oldColName = pgNameKey(oldColName);
  const targetName = format === "postgres" ? pgNameKey(newColName) : newColName;
  if (format === "postgres" && pgSystemColumns.has(targetName)) {
    return { ok: false, error: { message: `Column name '${targetName}' conflicts with a PostgreSQL system column.`, code: "42701" } };
  }
  const edit = { table: tableName, oldName: oldColName, newName: newColName, uses: [], patches: new Map() };
  const original = readSchema(code, format, oldColName === newColName ? null : edit);
  if (!original.ok) return { ok: false, error: original.error };
  let expected;
  try { expected = renameColumnInAst(original.ast, tableName, oldColName, targetName); }
  catch (err) { return { ok: false, error: { message: err.message } }; }
  if (oldColName === newColName) return { ok: true, code, ast: original.ast };
  const parts = [];
  let last = 0;
  for (const [start, { end, text }] of [...edit.patches].sort(([a], [b]) => a - b)) {
    parts.push(code.slice(last, start), text);
    last = end;
  }
  parts.push(code.slice(last));
  const patched = parts.join(""), parsed = parseSchema(patched, format);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  if (JSON.stringify(parsed.ast) !== JSON.stringify(expected)) {
    return { ok: false, error: { message: "Cannot safely locate every use of this column in the source." } };
  }
  return { ok: true, code: patched, ast: parsed.ast };
}

function xml(value) {
  return String(value).replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "\ufffd")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

const headerHeight = 34, rowHeight = 32;

function labelWidth(label) {
  let width = 0;
  for (const char of label) width += char.codePointAt(0) < 128 ? 9 : 17;
  return width;
}

// Both renderers consume this Map<tableName, {x, y, width, height, rows, keyX}>.
// Rows and their text measurements are in unscaled SVG user units.
export function measureTableLayout(ast, positions = {}) {
  const foreign = new Set(ast.refs.filter(r => r.relation !== "<>").map(r => JSON.stringify([r.fromTable, r.fromCol])));
  const boxes = new Map();
  const positioned = [], automatic = [];
  let x = 0, y = 0, tallest = 0;
  const across = Math.max(1, Math.min(3, Math.ceil(Math.sqrt(ast.tables.length))));
  for (const [i, table] of ast.tables.entries()) {
    let longestName = 0, longestType = 0, longestKey = 0;
    const rows = table.columns.map((col, index) => {
      const keys = [];
      if (col.pk) keys.push("PK");
      if (foreign.has(JSON.stringify([table.name, col.name]))) keys.push("FK");
      if (col.notNull && !col.pk) keys.push("NN");
      if (col.unique) keys.push("UQ");
      const flags = keys.join(" ");
      longestName = Math.max(longestName, labelWidth(col.name));
      longestType = Math.max(longestType, labelWidth(col.type));
      longestKey = Math.max(longestKey, labelWidth(flags));
      return { col, flags, y: headerHeight + index * rowHeight + rowHeight / 2 };
    });
    const width = Math.max(256, labelWidth(table.name) + 36, longestName + longestType + longestKey + 64);
    const height = headerHeight + Math.max(1, rows.length) * rowHeight + 8;
    const pos = positions instanceof Map ? positions.get(table.name) : positions && Object.hasOwn(positions, table.name) && positions[table.name];
    const box = {
      table, rows, width, height, keyX: 30 + longestName,
      x: Number.isFinite(pos?.x) ? pos.x : x, y: Number.isFinite(pos?.y) ? pos.y : y,
    };
    if (Number.isFinite(pos?.x) || Number.isFinite(pos?.y)) positioned.push(box);
    else automatic.push(box);
    boxes.set(table.name, box);
    tallest = Math.max(tallest, height);
    if ((i + 1) % across === 0) { x = 0; y += tallest + 64; tallest = 0; }
    else x += width + 92;
  }
  if (!positioned.length) return boxes; // The generated grid already has gutters.
  const placed = [];
  for (const box of [...positioned, ...automatic]) {
    const sameBand = placed.filter(b => b.y <= box.y + box.height && box.y <= b.y + b.height);
    // Place user-supplied coordinates first. Moving right across sorted
    // intervals cannot re-enter an earlier card, even when several coincide.
    for (const previous of sameBand.sort((a, b) => a.x - b.x)) {
      if (box.x + box.width < previous.x) break;
      if (box.x <= previous.x + previous.width) box.x = previous.x + previous.width + 72;
    }
    placed.push(box);
  }
  return boxes;
}

function svgEdge(ref, boxes) {
  const from = boxes.get(ref.fromTable), to = boxes.get(ref.toTable);
  const source = from?.rows.find(r => r.col.name === ref.fromCol);
  const target = to?.rows.find(r => r.col.name === ref.toCol);
  if (!source || !target) throw new RangeError("Cannot draw a foreign key with an unknown endpoint.");
  const y1 = from.y + source.y, y2 = to.y + target.y;
  const right1 = from.x + from.width, right2 = to.x + to.width;
  let path, extent = Math.max(right1, right2);
  if (right1 + 12 < to.x || right2 + 12 < from.x) {
    const forward = right1 < to.x;
    const x1 = forward ? right1 : from.x, x2 = forward ? to.x : right2;
    const mid = (x1 + x2) / 2;
    path = `M ${x1} ${y1} C ${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`;
  } else {
    extent += 36;
    path = y1 === y2
      ? `M ${right1} ${y1} H ${extent} v -10 h -12 V ${y2} H ${right2}`
      : `M ${right1} ${y1} H ${extent} V ${y2} H ${right2}`;
  }
  const sourceName = xml(ref.fromTable + "." + ref.fromCol), targetName = xml(ref.toTable + "." + ref.toCol);
  return {
    extent, markup: `<path data-from="${sourceName}" data-to="${targetName}" d="${path}" fill="none" stroke="#42585c" stroke-width="2" marker-end="url(#fk-arrow)"><title>${sourceName} to ${targetName}</title></path>`,
  };
}

function svgTable(box) {
  const { table, width, height } = box, name = xml(table.name);
  const rows = box.rows.map(({ col, flags, y }) => {
    const field = xml(col.name);
    return `<g data-testid="col-node-${name}-${field}"><path d="M 1 ${y - rowHeight / 2} h ${width - 2}" stroke="#d8ddda"/>
<text x="14" y="${y + 5}">${field}</text><text x="${box.keyX}" y="${y + 5}" fill="#325f52" font-size="12">${flags}</text><text x="${width - 14}" y="${y + 5}" text-anchor="end" fill="#424c51">${xml(col.type)}</text></g>`;
  });
  return `<g data-table="${name}" transform="translate(${box.x} ${box.y})">
<rect width="${width}" height="${height}" rx="4" fill="#ffffff" stroke="#515b59"/>
<rect x="1" y="1" width="${width - 2}" height="${headerHeight - 1}" rx="3" fill="#222c2b"/>
<text x="14" y="22" fill="#ffffff" font-size="15" font-weight="bold">${name}</text>
${rows.join("\n")}
</g>`;
}

export function renderErSvg(ast, positions = {}) {
  if (!ast.tables.length) throw new RangeError(noTables);
  const boxes = measureTableLayout(ast, positions);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const b of boxes.values()) {
    left = Math.min(left, b.x); top = Math.min(top, b.y);
    right = Math.max(right, b.x + b.width); bottom = Math.max(bottom, b.y + b.height);
  }
  const edges = ast.refs.map(ref => {
    const edge = svgEdge(ref, boxes);
    right = Math.max(right, edge.extent);
    return edge.markup;
  });
  left -= 24; top -= 24;
  const width = right - left + 24, height = bottom - top + 24;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${left} ${top} ${width} ${height}" role="img" aria-labelledby="diagram-title">
<title id="diagram-title">Entity relationship diagram</title>
<defs><marker id="fk-arrow" viewBox="0 0 10 8" refX="9" refY="4" markerWidth="7" markerHeight="6" orient="auto"><path d="M 0 0 L 10 4 L 0 8 Z" fill="#42585c"/></marker></defs>
<rect x="${left}" y="${top}" width="${width}" height="${height}" fill="#f8f9f7"/>
${edges.join("\n")}
<g font-family="monospace" font-size="13" fill="#172021">
${[...boxes.values()].map(svgTable).join("\n")}
</g>
</svg>`;
}
