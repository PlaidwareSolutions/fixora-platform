import { readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

import { IGNORED_DIRECTORIES, SOURCE_EXTENSIONS } from '../constants.js';
import type { ScanResult } from '../scan.js';
import { toPosix } from '../source-files.js';
import { compareStrings, errorMessage } from '../util.js';
import { type Violation, violation } from '../violation.js';

/**
 * No policy back door (ADR-0010 PE-21 and its Verification; FIX-RISK-001 decision D12, AC-11): no
 * migration, seed or script creates or changes a policy definition, version, value or decision.
 * Those rows are written only by the Trust & Risk repositories under
 * `domains/trust-risk/src/infrastructure/`, driven by the lifecycle commands of FIX-RISK-002.
 *
 * The rule walks the whole repository except the root `docs/` directory and the ignored build and
 * dependency directories, reads every SQL, shell and JavaScript or TypeScript file as plain text,
 * and reports a write form (`INSERT INTO`, `UPDATE`, `DELETE FROM`, `TRUNCATE`, `COPY`,
 * `MERGE INTO`) whose target is one of the four policy tables of the `risk` schema, schema
 * qualified, each part bare or double-quoted, in any file outside the allowed directory. A
 * trust-risk-owned migration is therefore caught too, which the owner rule of `db:validate` does
 * not catch. Comments and dollar-quoted bodies are not masked: a `DO` block in a migration runs at
 * migration time and is exactly the back door PE-21 forbids.
 *
 * One statement shape is not reported: the serialisation bump of the exclusive-activation guard
 * (D7), an update of the definitions table whose assignment list is exactly
 * `activation_guard = activation_guard + 1` (whitespace-normalised) followed by `WHERE`, `;` or the
 * end of the text. It writes no policy content; any other column in the list is reported.
 *
 * It is a lexical guard, not runtime enforcement: SQL assembled at run time, an interpolated or
 * unqualified table name, and any indirect construct evade it. Human review remains required.
 */
export const POLICY_SCHEMA = 'risk';

/** The four policy tables PE-21 protects. Retention holds are placed by people and are not listed. */
export const POLICY_TABLES: readonly string[] = Object.freeze([
  'policy_definitions',
  'policy_versions',
  'policy_conditions',
  'policy_decisions',
]);

/** The only directory whose files may write the policy tables (repository-relative, POSIX). */
export const POLICY_WRITE_ALLOWED_PREFIX = 'domains/trust-risk/src/infrastructure/';

/** The extensions read: the scanner's source files, SQL and shell. */
export const POLICY_SCAN_EXTENSIONS: readonly string[] = Object.freeze([
  ...SOURCE_EXTENSIONS,
  '.sql',
  '.sh',
]);

/** Root-level directories never walked besides the ignored ones: documentation only. */
const SKIPPED_ROOT_DIRECTORIES: ReadonlySet<string> = new Set(['docs']);

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const QNAME = String.raw`${IDENT}\s*\.\s*${IDENT}`;
const LIST_ITEM = String.raw`(?:ONLY\s+)?${QNAME}(?:\s*\*)?`;

/** Each write form, with group 1 the target (for `TRUNCATE`, the comma-separated target list). */
const WRITE_FORMS: readonly (readonly [string, RegExp])[] = [
  ['INSERT', new RegExp(String.raw`\bINSERT\s+INTO\s+(${QNAME})`, 'gi')],
  ['UPDATE', new RegExp(String.raw`\bUPDATE\s+(?:ONLY\s+)?(${QNAME})`, 'gi')],
  ['DELETE', new RegExp(String.raw`\bDELETE\s+FROM\s+(?:ONLY\s+)?(${QNAME})`, 'gi')],
  ['MERGE', new RegExp(String.raw`\bMERGE\s+INTO\s+(?:ONLY\s+)?(${QNAME})`, 'gi')],
  ['COPY', new RegExp(String.raw`\bCOPY\s+(${QNAME})`, 'gi')],
  [
    'TRUNCATE',
    new RegExp(String.raw`\bTRUNCATE\s+(?:TABLE\s+)?(${LIST_ITEM}(?:\s*,\s*${LIST_ITEM})*)`, 'gi'),
  ],
];

const NAME_IN_LIST = new RegExp(QNAME, 'g');
const NAME_PART = /"((?:[^"]|"")+)"|([A-Za-z_][A-Za-z0-9_$]*)/g;

/** The D7 bump's assignment list, read right after an update target of the definitions table. */
const ACTIVATION_GUARD_BUMP =
  /^\s+SET\s+activation_guard\s*=\s*activation_guard\s*\+\s*1(?=\s*(?:WHERE\b|;|$))/i;

/** The parts of a qualified name: quoted parts verbatim, bare parts folded to lower case. */
function nameParts(raw: string): readonly string[] {
  const parts: string[] = [];
  for (const match of raw.matchAll(NAME_PART)) {
    if (match[1] !== undefined) parts.push(match[1].replaceAll('""', '"'));
    else if (match[2] !== undefined) parts.push(match[2].toLowerCase());
  }
  return parts;
}

function policyTableOf(raw: string): string | undefined {
  const [schema, table, extra] = nameParts(raw);
  if (extra !== undefined || schema !== POLICY_SCHEMA || table === undefined) return undefined;
  return POLICY_TABLES.includes(table) ? table : undefined;
}

export interface PolicyWrite {
  /** The qualified target as written, for example `risk.policy_versions`. */
  readonly token: string;
  readonly table: string;
  /** 1-based line of the target. */
  readonly line: number;
}

/**
 * Every recognisable write to a policy table in `text`, in order of position. A backslash before a
 * double quote (an escaped quote inside a JavaScript string) is read as the quote itself.
 */
export function policyWrites(source: string): PolicyWrite[] {
  const text = source.replaceAll('\\"', '"');
  const found: (PolicyWrite & { readonly index: number })[] = [];
  const lineAt = (index: number): number => text.slice(0, index).split('\n').length;
  for (const [form, pattern] of WRITE_FORMS) {
    for (const match of text.matchAll(pattern)) {
      const target = match[1];
      if (target === undefined) continue;
      const targetIndex = match.index + match[0].length - target.length;
      const items =
        form === 'TRUNCATE'
          ? [...target.matchAll(NAME_IN_LIST)].map((item) => ({
              token: item[0],
              index: targetIndex + item.index,
            }))
          : [{ token: target, index: targetIndex }];
      for (const item of items) {
        const table = policyTableOf(item.token);
        if (table === undefined) continue;
        if (
          form === 'UPDATE' &&
          table === 'policy_definitions' &&
          ACTIVATION_GUARD_BUMP.test(text.slice(item.index + item.token.length))
        ) {
          continue;
        }
        found.push({ token: item.token, table, line: lineAt(item.index), index: item.index });
      }
    }
  }
  return found
    .sort((left, right) => left.index - right.index)
    .map(({ token, table, line }) => ({ token, table, line }));
}

/** Every file the rule reads, repository-relative, in a deterministic order. */
function candidateFiles(root: string, failures: Violation[]): string[] {
  const files: string[] = [];
  const walk = (dir: string, atRoot: boolean): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      failures.push(
        violation('ARCH_SCAN_FAILED', `directory could not be read: ${errorMessage(error)}`, {
          path: toPosix(relative(root, dir)) || '.',
        }),
      );
      return;
    }
    entries.sort((left, right) => compareStrings(left.name, right.name));
    for (const entry of entries) {
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(entry.name)) continue;
        if (atRoot && SKIPPED_ROOT_DIRECTORIES.has(entry.name)) continue;
        walk(absolute, false);
      } else if (entry.isFile() && POLICY_SCAN_EXTENSIONS.includes(extname(entry.name))) {
        files.push(toPosix(relative(root, absolute)));
      }
    }
  };
  walk(root, true);
  return files;
}

export function policyBackdoorWriteRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const path of candidateFiles(scan.root, violations)) {
    if (path.startsWith(POLICY_WRITE_ALLOWED_PREFIX)) continue;
    let text: string;
    try {
      text = readFileSync(join(scan.root, path), 'utf8');
    } catch (error) {
      violations.push(
        violation('ARCH_SCAN_FAILED', `file could not be read: ${errorMessage(error)}`, { path }),
      );
      continue;
    }
    for (const write of policyWrites(text)) {
      violations.push(
        violation(
          'ARCH_POLICY_BACKDOOR_WRITE',
          `writes the policy table ${POLICY_SCHEMA}.${write.table} outside ${POLICY_WRITE_ALLOWED_PREFIX}; no migration, seed or script creates or changes a policy definition, version, value or decision (ADR-0010 PE-21): they are written only by the Trust & Risk repositories through the lifecycle commands`,
          { path, line: write.line, specifier: write.token },
        ),
      );
    }
  }
  return violations;
}
