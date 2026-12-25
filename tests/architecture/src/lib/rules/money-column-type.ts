import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { ScanResult } from '../scan.js';
import { compareStrings, errorMessage } from '../util.js';
import { type Violation, violation } from '../violation.js';

/**
 * Money columns follow ADR-0018 (rule M-15, third bullet; M-4 and M-5; FIX-COM-001 decision D-27).
 * A lexical guard over every migration of `platform/database/migrations`, every schema, in each
 * `CREATE TABLE` (schema-qualified or not), `ALTER TABLE ... ADD COLUMN` and
 * `ALTER TABLE ... ALTER COLUMN ... [SET DATA] TYPE` (review m1). M-4 names an amount
 * `<meaning>_minor`, and that is what the rule enforces:
 *
 * - a column named `*_minor` is `bigint NOT NULL` with a CHECK naming it and the M-6 bound
 *   (9007199254740991), and its table has a `currency` column carrying both M-5 checks: the format
 *   `currency ~ '^[A-Z]{3}$'` and the separately named `CONSTRAINT <table>_currency_supported`;
 * - a column named like money (`amount`, `price`, `fee` or `cost`, singular or plural, as a word
 *   segment) that is not `*_minor` is a finding: either it is an amount and takes the M-4 name, or it
 *   is a reference and ends in `_id`;
 * - no money-named column is `numeric`, `decimal`, `real`, `double precision`, `float`,
 *   `integer`, `int`, `smallint` or `money`, and no column of any name is of the PostgreSQL `money`
 *   type (no currency, a locale-dependent text form: rejected by the ADR's options table);
 * - a `CREATE DOMAIN` is resolved to its base type, so a domain over `numeric` used for an amount
 *   is caught, and a domain over `money` is itself a finding.
 *
 * A table that gains a `*_minor` column by `ALTER TABLE` is judged against its `CREATE TABLE` and
 * every later change in the directory. The M-15 allowlist has one entry here: the stored AI cost of
 * M-18 (`MONEY_COLUMN_ALLOWLIST`), exempt from the M-4 name only and only as a `bigint`. Comments are removed before the
 * scan; dollar-quoted bodies are not (a function body never declares a column). It is not a SQL
 * parser: a column declared through dynamic SQL evades it, and human review remains required.
 */
export const MIGRATIONS_DIRECTORY = 'platform/database/migrations';

/**
 * ADR-0018 M-15 and M-18: the stored AI cost (FIX-DIAG-012), whole micro-US-dollars of Fixora's own
 * spend on a vendor, never customer money. It keeps its unit in its name (`_micro_usd`), as M-18
 * asks, and is not minor units of a currency, so it does not take the M-4 name. Each entry is one
 * exact `schema.table.column`; it is exempt from the name finding only while it is a `bigint`.
 * Nothing else may be added without a decision that says so.
 */
export const MONEY_COLUMN_ALLOWLIST: readonly {
  readonly column: string;
  readonly source: 'ADR-0018 M-18';
}[] = Object.freeze([
  Object.freeze({
    column: 'diagnosis.ai_provider_calls.cost_micro_usd',
    source: 'ADR-0018 M-18' as const,
  }),
  Object.freeze({
    column: 'diagnosis.label_read_calls.cost_ceiling_micro_usd',
    source: 'ADR-0018 M-18' as const,
  }),
]);

const MONEY_WORD = /(^|_)(amounts?|prices?|fees?|costs?)(_|$)/;
const MONEY_NAME = new RegExp(`${MONEY_WORD.source}|_minor$`);
const BOUND = '9007199254740991';
const FORBIDDEN_TYPES =
  /^(numeric|decimal|real|double\s+precision|float[0-9]*|integer|int[248]?|smallint|money)\b/i;
const MONEY_TYPE = /^money\b/i;
const CURRENCY_FORMAT = /currency\s*~\s*'\^\[A-Z\]\{3\}\$'/;

const IDENT = String.raw`(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)`;
/** A table name, schema-qualified or not (review m1). */
const QNAME = String.raw`(?:${IDENT}\s*\.\s*)?${IDENT}`;
const CREATE_DOMAIN = new RegExp(
  String.raw`\bCREATE\s+DOMAIN\s+(${QNAME})\s+(?:AS\s+)?([^;]*);`,
  'gi',
);
const ALTER_TYPE =
  /\bALTER\s+(?:COLUMN\s+)?("?[a-z_][a-z0-9_]*"?)\s+(?:SET\s+DATA\s+)?TYPE\s+([^,]*)/gi;
const CREATE_TABLE = new RegExp(
  String.raw`\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QNAME})\s*\(`,
  'gi',
);
const ALTER_TABLE = new RegExp(
  String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${QNAME})\s+([^;]*);`,
  'gi',
);
const ADD_COLUMN =
  /\bADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?("?[a-z_][a-z0-9_]*"?)\s+([^,]*)/gi;
const ADD_CONSTRAINT = /\bADD\s+CONSTRAINT\s+/i;
const TABLE_CONSTRAINT = /^(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN|EXCLUDE|LIKE)\b/i;

/** The text without `--` comments, keeping line numbers (string literals never hold `--` here). */
export function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '');
}

const unquote = (name: string): string =>
  name.replaceAll('"', '').replace(/\s+/g, '').toLowerCase();

/** The text between the parenthesis at `open` and its match, and the index after the match. */
function balanced(text: string, open: number): { readonly body: string; readonly end: number } {
  let depth = 0;
  let quoted = false;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === "'") quoted = !quoted;
    if (quoted) continue;
    if (char === '(') depth += 1;
    if (char === ')') {
      depth -= 1;
      if (depth === 0) return { body: text.slice(open + 1, index), end: index + 1 };
    }
  }
  return { body: text.slice(open + 1), end: text.length };
}

/** The top-level comma-separated items of a table body, with their offsets into the body. */
function items(body: string): { readonly text: string; readonly offset: number }[] {
  const found: { text: string; offset: number }[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let index = 0; index <= body.length; index += 1) {
    const char = body[index];
    if (char === "'") quoted = !quoted;
    if (quoted) continue;
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if ((char === ',' && depth === 0) || index === body.length) {
      found.push({ text: body.slice(start, index), offset: start });
      start = index + 1;
    }
  }
  return found;
}

export interface MoneyColumnFinding {
  readonly table: string;
  readonly column: string;
  readonly line: number;
  readonly problem: string;
}

interface Column {
  readonly table: string;
  readonly name: string;
  readonly definition: string;
  readonly line: number;
  /** A type change of an existing column: only the type is judged. */
  readonly altered: boolean;
}

/** Every column declared, and the constraint text of every table, in one migration's text. */
function declarations(sql: string): {
  readonly columns: Column[];
  readonly constraints: Map<string, string[]>;
  readonly domains: Map<string, { readonly base: string; readonly line: number }>;
} {
  const text = stripSqlComments(sql);
  const lineAt = (index: number): number => text.slice(0, index).split('\n').length;
  const columns: Column[] = [];
  const constraints = new Map<string, string[]>();
  const domains = new Map<string, { readonly base: string; readonly line: number }>();
  const addConstraint = (table: string, more: string) =>
    constraints.set(table, [...(constraints.get(table) ?? []), more]);

  for (const match of text.matchAll(CREATE_DOMAIN)) {
    domains.set(unquote(match[1] ?? ''), {
      base: (match[2] ?? '').trim(),
      line: lineAt(match.index),
    });
  }

  for (const match of text.matchAll(CREATE_TABLE)) {
    const table = unquote(match[1] ?? '');
    const open = match.index + match[0].length - 1;
    const { body } = balanced(text, open);
    for (const item of items(body)) {
      const trimmed = item.text.trim();
      if (trimmed === '') continue;
      if (TABLE_CONSTRAINT.test(trimmed)) {
        addConstraint(table, trimmed);
        continue;
      }
      const [, name = '', definition = ''] =
        /^("?[A-Za-z_][A-Za-z0-9_]*"?)\s+([\s\S]*)$/.exec(trimmed) ?? [];
      const leading = item.text.length - item.text.trimStart().length;
      columns.push({
        table,
        name: unquote(name),
        definition: definition.trim(),
        line: lineAt(open + 1 + item.offset + leading),
        altered: false,
      });
      addConstraint(table, trimmed);
    }
  }

  for (const match of text.matchAll(ALTER_TABLE)) {
    const table = unquote(match[1] ?? '');
    const actions = match[2] ?? '';
    const actionsAt = match.index + match[0].length - 1 - actions.length;
    if (ADD_CONSTRAINT.test(actions)) addConstraint(table, actions);
    for (const add of actions.matchAll(ADD_COLUMN)) {
      const name = unquote(add[1] ?? '');
      if (name === 'constraint') continue;
      columns.push({
        table,
        name,
        definition: (add[2] ?? '').trim(),
        line: lineAt(actionsAt + add.index),
        altered: false,
      });
      addConstraint(table, add[0]);
    }
    for (const change of actions.matchAll(ALTER_TYPE)) {
      columns.push({
        table,
        name: unquote(change[1] ?? ''),
        definition: (change[2] ?? '').trim(),
        line: lineAt(actionsAt + change.index),
        altered: true,
      });
    }
  }
  return { columns, constraints, domains };
}

/**
 * Every finding of the rule over a set of migrations, given in apply order as `[file, text]`. The
 * currency checks of a table are gathered across the whole set before any column is judged.
 */
export function moneyColumnFindings(
  migrations: readonly (readonly [string, string])[],
): (MoneyColumnFinding & { readonly file: string })[] {
  const parsed = migrations.map(([file, sql]) => ({ file, ...declarations(sql) }));
  const tableItems = new Map<string, string[]>();
  const domains = new Map<string, string>();
  for (const parse of parsed) {
    for (const [table, items] of parse.constraints) {
      tableItems.set(table, [...(tableItems.get(table) ?? []), ...items]);
    }
    for (const [name, { base }] of parse.domains) domains.set(name, base);
  }
  /** The type text with a domain replaced by its base type (one level is all a domain allows). */
  const resolved = (type: string): string => {
    const first = /^("?[A-Za-z_][A-Za-z0-9_.]*"?)/.exec(type)?.[1];
    const base = first === undefined ? undefined : domains.get(unquote(first));
    return base === undefined ? type : `${base} ${type.slice(first?.length ?? 0)}`;
  };
  const findings: (MoneyColumnFinding & { readonly file: string })[] = [];
  for (const parse of parsed) {
    for (const [name, { base, line }] of parse.domains) {
      if (MONEY_TYPE.test(base)) {
        findings.push({
          file: parse.file,
          table: '(domain)',
          column: name,
          line,
          problem: 'is a domain over the PostgreSQL money type',
        });
      }
    }
  }
  for (const { file, columns } of parsed) {
    for (const column of columns) {
      const at = { file, table: column.table, column: column.name, line: column.line };
      const type = resolved(column.definition);
      if (MONEY_TYPE.test(type)) {
        findings.push({ ...at, problem: 'is of the PostgreSQL money type' });
        continue;
      }
      if (MONEY_NAME.test(column.name) && FORBIDDEN_TYPES.test(type)) {
        findings.push({
          ...at,
          problem: `is a money column of type ${(FORBIDDEN_TYPES.exec(type)?.[0] ?? '').toLowerCase()}; an amount is bigint minor units`,
        });
        continue;
      }
      const isMinor = column.name.endsWith('_minor');
      const exempt =
        /^bigint\b/i.test(type) &&
        MONEY_COLUMN_ALLOWLIST.some((entry) => entry.column === `${column.table}.${column.name}`);
      if (!exempt && !isMinor && !column.name.endsWith('_id') && MONEY_WORD.test(column.name)) {
        findings.push({
          ...at,
          problem: 'is named like money but not *_minor (M-4): an amount is <meaning>_minor',
        });
        continue;
      }
      if (!isMinor) continue;
      if (!/^bigint\b/i.test(type)) {
        findings.push({ ...at, problem: 'is a *_minor column that is not bigint' });
        continue;
      }
      if (column.altered) continue;
      if (!/\bNOT\s+NULL\b/i.test(type)) {
        findings.push({ ...at, problem: 'is a *_minor column that is not NOT NULL' });
      }
      const items = tableItems.get(column.table) ?? [];
      const table = items.join('\n');
      const named = new RegExp(String.raw`\b${column.name}\b`);
      if (
        !items.some((item) => /\bCHECK\b/i.test(item) && named.test(item) && item.includes(BOUND))
      ) {
        findings.push({ ...at, problem: `has no CHECK bounding it to ±${BOUND} (M-6)` });
      }
      const short = column.table.split('.').at(-1) ?? column.table;
      if (!/(^|\n)\s*currency\s+text\b/i.test(table) || !CURRENCY_FORMAT.test(table)) {
        findings.push({
          ...at,
          problem: `is in a table without a currency text column checked against '^[A-Z]{3}$'`,
        });
      }
      if (
        !new RegExp(
          String.raw`CONSTRAINT\s+${short}_currency_supported\s+CHECK\s*\(\s*currency\s+IN\b`,
          'i',
        ).test(table)
      ) {
        findings.push({
          ...at,
          problem: `is in a table without CONSTRAINT ${short}_currency_supported CHECK (currency IN (...))`,
        });
      }
    }
  }
  return findings;
}

export function moneyColumnTypeRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  const directory = join(scan.root, MIGRATIONS_DIRECTORY);
  let names: string[];
  try {
    names = readdirSync(directory)
      .filter((name) => name.endsWith('.sql'))
      .sort(compareStrings);
  } catch (error) {
    // a fixture or a checkout without migrations has no money column to judge
    if ((error as { code?: unknown }).code === 'ENOENT') return [];
    return [
      violation('ARCH_SCAN_FAILED', `directory could not be read: ${errorMessage(error)}`, {
        path: MIGRATIONS_DIRECTORY,
      }),
    ];
  }
  const migrations: [string, string][] = [];
  for (const name of names) {
    const path = `${MIGRATIONS_DIRECTORY}/${name}`;
    try {
      migrations.push([path, readFileSync(join(scan.root, path), 'utf8')]);
    } catch (error) {
      violations.push(
        violation('ARCH_SCAN_FAILED', `file could not be read: ${errorMessage(error)}`, { path }),
      );
    }
  }
  for (const finding of moneyColumnFindings(migrations)) {
    violations.push(
      violation(
        'ARCH_MONEY_COLUMN_TYPE',
        `column ${finding.table}.${finding.column} ${finding.problem} (ADR-0018 M-4, M-5, M-15): an amount is a bigint NOT NULL count of minor units named *_minor, in a table whose one currency column carries the format check and <table>_currency_supported`,
        { path: finding.file, line: finding.line, specifier: `${finding.table}.${finding.column}` },
      ),
    );
  }
  return violations;
}
