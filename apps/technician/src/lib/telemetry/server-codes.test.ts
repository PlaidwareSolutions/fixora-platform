import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type ClientReport, createReporter } from '../reporting';
import { SERVER_CODES_BY_OPERATION } from './server-codes';
import { isServerCode } from './vocabulary';

/** FIX-TECH-019 review M-1: the server codes a report may carry are exactly the contract's. */

const CONTRACT = join(__dirname, '../../../../../contracts/generated/api/operations.json');
const SRC = join(__dirname, '../..');

interface Operation {
  readonly operationId: string;
  readonly errorCodes: readonly string[];
}

function sources(directory: string = SRC): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test(-support)?\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('the server codes of a report (T-SC-*)', () => {
  const contract = (JSON.parse(readFileSync(CONTRACT, 'utf8')) as { operations: Operation[] })
    .operations;
  const called = new Set(
    sources().flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/\.call\(\s*'([A-Za-z0-9]+)'/g)].map(
        (m) => m[1] ?? '',
      ),
    ),
  );

  it('equal the contract errorCodes of exactly the operations this app calls (T-SC-0)', () => {
    const expected = Object.fromEntries(
      [...called]
        .sort()
        .map((id) => [
          id,
          [
            ...(contract.find((o) => o.operationId === id)?.errorCodes ?? [
              '<not in the contract>',
            ]),
          ],
        ]),
    );
    expect(called.size).toBeGreaterThan(30);
    expect(
      Object.fromEntries(Object.entries(SERVER_CODES_BY_OPERATION).map(([k, v]) => [k, [...v]])),
    ).toEqual(expected);
    const all = new Set(contract.flatMap((o) => o.errorCodes));
    for (const codes of Object.values(SERVER_CODES_BY_OPERATION)) {
      for (const code of codes) expect(all, code).toContain(code);
    }
  });

  it('accept a declared code only for its operation, and no customer-shaped upper-case string (T-SC-1)', () => {
    expect(isServerCode('SERVICE_WRITE_NOT_ALLOWED_IN_STATE', 'recordTechnicianFinding')).toBe(
      true,
    );
    expect(isServerCode('SERVICE_WRITE_NOT_ALLOWED_IN_STATE', 'getTechnicianFindings')).toBe(false);
    expect(isServerCode('SERVICE_WRITE_NOT_ALLOWED_IN_STATE')).toBe(true);
    expect(isServerCode('AUTH_FORBIDDEN', 'notAnOperation')).toBe(false);
    expect(isServerCode('AUTH_FORBIDDEN', 'toString')).toBe(false);
    const seen: ClientReport[] = [];
    const reporter = createReporter((report) => seen.push(report));
    for (const code of [
      'ZIP_77406',
      'LAT_29_7604_LNG_95_3698',
      'MARIA_ALVAREZ',
      'OAK_LANE_RICHMOND',
      'SN_4471_AB',
      'A7135550100_X',
    ]) {
      expect(isServerCode(code), code).toBe(false);
      reporter.report({ kind: 'error', name: 'api_failed', route: '/sync', code });
      reporter.report({
        kind: 'error',
        name: 'api_failed',
        route: '/sync',
        code,
        operation: 'recordTechnicianFinding',
      });
    }
    expect(seen).toEqual([]);
    reporter.report({
      kind: 'error',
      name: 'api_failed',
      route: '/sync',
      code: 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
      operation: 'getTechnicianFindings',
    });
    expect(seen).toEqual([]);
  });

  it('every API call names its operation as a string literal, except the observer itself (second review, minor 5; T-SC-2)', () => {
    // a call through a variable would be missing from T-SC-0's list: its codes would read as
    // undeclared_code (fail-safe: accuracy, not privacy); this keeps the list complete
    const allowed = [
      /Object\.prototype\.hasOwnProperty\.call\(/,
      /\(onChange as Method\)\.call\(/,
      /\bapi\.call\(operation, input\)$/,
    ];
    const found: string[] = [];
    for (const file of sources()) {
      for (const m of readFileSync(file, 'utf8').matchAll(
        /[\w.()\s]*?\.call\(\s*([^'\s][^)]*)\)/g,
      )) {
        const call = (m[0] ?? '').trim();
        if (allowed.some((pattern) => pattern.test(call))) continue;
        found.push(`${file.slice(SRC.length + 1)}: ${call}`);
      }
    }
    expect(found).toEqual([]);
  });
});
