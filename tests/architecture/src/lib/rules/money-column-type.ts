import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { ScanResult } from '../scan.js';
import { compareStrings, errorMessage } from '../util.js';
import { type Violation, violation } from '../violation.js';

/**
 * Money columns follow ADR-0018 (rule M-15, third bullet; M-4 and M-5; FIX-COM-001 decision D-27).
 * A lexical guard over every migration of `platform/database/migrations`: in each `CREATE TABLE`
 * and each `ALTER TABLE ... ADD COLUMN`,
 *
 * - a column named `*_minor` is `bigint NOT NULL`, and its table has a `currency` column carrying
 *   both M-5 checks: the format `currency ~ '^[A-Z]{3}$'` and the separately named
 *   `CONSTRAINT <table>_currency_supported`;
 * - no column whose name has `amount`, `price` or `fee` as a word segment, or ends in `_minor`, is
 *   `numeric`, `decimal`, `real`, `double precision`, `float`, `integer`, `int`, `smallint` or
 *   `money`;
 * - no column of any name is of the PostgreSQL `money` type (no currency, a locale-dependent text
 *   form: rejected by the ADR's options table).
 *
 * A table that gains a `*_minor` column by `ALTER TABLE` is judged against its `CREATE TABLE` and
 * every later change in the directory. The M-15 allowlist names TypeScript fields (the AI cost of
 * M-18) and has no entry here: no migration holds such a value. Comments are removed before the
 * scan; dollar-quoted bodies are not (a function body never declares a column). It is not a SQL
 * parser: a column declared through dynamic SQL evades it, and human review remains required.
 */
export const MIGRATIONS_DIRECTORY = 'platform/database/migrations';

const MONEY_NAME = /(^|_)(amount|price|fee)(_|$)|_minor$/;
const FORBIDDEN_TYPES =
  /^(numeric|decimal|real|double\s+precision|float[0-9]*|integer|int[248]?|smallint|money)\b/i;
const MONEY_TYPE = /^money\b/i;
const CURRENCY_FORMAT = /currency\s*~\s*'\^\[A-Z\]\{3\}\$'/;

const QNAME = String.raw`(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\s*\.\s*(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)`;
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
}

/** Every column declared, and the constraint text of every table, in one migration's text. */
function declarations(sql: string): {
  readonly columns: Column[];
  readonly constraints: Map<string, string>;
} {
  const text = stripSqlComments(sql);
  const lineAt = (index: number): number => text.slice(0, index).split('\n').length;
  const columns: Column[] = [];
  const constraints = new Map<string, string>();
  const addConstraint = (table: string, more: string) =>
    constraints.set(table, `${constraints.get(table) ?? ''}\n${more}`);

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
      });
      addConstraint(table, add[0]);
    }
  }
  return { columns, constraints };
}

/**
 * Every finding of the rule over a set of migrations, given in apply order as `[file, text]`. The
 * currency checks of a table are gathered across the whole set before any column is judged.
 */
export function moneyColumnFindings(
  migrations: readonly (readonly [string, string])[],
): (MoneyColumnFinding & { readonly file: string })[] {
  const parsed = migrations.map(([file, sql]) => ({ file, ...declarations(sql) }));
  const tableText = new Map<string, string>();
  for (const { constraints } of parsed) {
    for (const [table, text] of constraints) {
      tableText.set(table, `${tableText.get(table) ?? ''}\n${text}`);
    }
  }
  const findings: (MoneyColumnFinding & { readonly file: string })[] = [];
  for (const { file, columns } of parsed) {
    for (const column of columns) {
      const at = { file, table: column.table, column: column.name, line: column.line };
      const type = column.definition;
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
      if (!column.name.endsWith('_minor')) continue;
      if (!/^bigint\b/i.test(type)) {
        findings.push({ ...at, problem: 'is a *_minor column that is not bigint' });
        continue;
      }
      if (!/\bNOT\s+NULL\b/i.test(type)) {
        findings.push({ ...at, problem: 'is a *_minor column that is not NOT NULL' });
      }
      const table = tableText.get(column.table) ?? '';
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
