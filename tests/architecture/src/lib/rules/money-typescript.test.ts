import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import {
  MONEY_ALLOWLIST,
  isMoneyName,
  moneyFloatArithmeticRule,
  moneyNumberFieldRule,
  wordsOf,
} from './money-typescript.js';

/**
 * ARCH_MONEY_NUMBER_FIELD and ARCH_MONEY_FLOAT_ARITHMETIC (ADR-0018 M-15; FIX-COM-001 review M4).
 * Each probe adds one module to the clean fixture and holds the rule to its findings. The probes
 * are written as fixture text, so this file declares no money field itself.
 */
const roots: string[] = [];
const FILE = 'domains/alpha/src/domain/entities/money-probe.ts';
const scanOf = (files: Record<string, string>) => {
  const root = makeFixture(files);
  roots.push(root);
  return scanWorkspace(root);
};
const numberFindings = (source: string, path = FILE) =>
  moneyNumberFieldRule(scanOf({ [path]: source })).map(
    (v) => `${String(v.line)} ${v.specifier ?? ''}`,
  );
const floatFindings = (source: string, path = FILE) =>
  moneyFloatArithmeticRule(scanOf({ [path]: source })).map(
    (v) => `${String(v.line)} ${v.specifier ?? ''}`,
  );
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('the money-name test', () => {
  test('amount, price and fee as word segments, and *Minor or *_minor, are money names', () => {
    for (const name of [
      'amount',
      'totalAmount',
      'amount_due',
      'unitPrice',
      'PRICE',
      'platform_fee',
      'feeBps',
      'amountMinor',
      'difference_minor',
    ]) {
      expect(isMoneyName(name), name).toBe(true);
    }
    for (const name of [
      'feedback',
      'priceless',
      'amounts',
      'count',
      'minority',
      'rate_bps',
      'costMicroUsd',
    ]) {
      expect(isMoneyName(name), name).toBe(false);
    }
    expect(wordsOf('platformFeeMinor')).toEqual(['platform', 'fee', 'minor']);
  });
});

describe('ARCH_MONEY_NUMBER_FIELD', () => {
  test('a property, parameter or variable named for money and annotated number is reported', () => {
    expect(
      numberFindings(
        [
          'export interface Quote { readonly amount: number; readonly total_minor: number | null; }',
          'export class Line { unitPrice: number = 0; }',
          'export function charge(feeMinor: number): void { void feeMinor; }',
          'export const platformFee: number = 1;',
          'export type Wire = { readonly prices: number[]; readonly price_list: readonly number[] };',
        ].join('\n'),
      ),
    ).toEqual([
      '1 amount',
      '1 total_minor',
      '2 unitPrice',
      '3 feeMinor',
      '4 platformFee',
      '5 price_list',
    ]);
  });

  test('Money, a bigint, the wire types, an unannotated name and a non-money name pass', () => {
    expect(
      numberFindings(
        [
          "import type { Money, MoneyWire, WireInteger } from '@fixora/money';",
          'export interface Ok { readonly amount: Money; readonly amountMinor: bigint; readonly wire: MoneyWire;',
          '  readonly amount_minor: WireInteger; readonly count: number; readonly feedback: number; }',
          'export const fee = 3;',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  test('generated code is exempt; packages, platform and apps are governed', () => {
    const field = 'export interface G { readonly amount: number; }\n';
    expect(numberFindings(field, 'packages/api-client/src/generated/types.ts')).toEqual([]);
    expect(numberFindings(field, 'packages/shared/src/x.ts')).toEqual(['1 amount']);
  });

  test('an allowlist entry exempts exactly its file and name', () => {
    const scan = scanOf({
      [FILE]: 'export const priceA: number = 1;\nexport const priceB: number = 2;\n',
    });
    const entry = {
      rule: 'ARCH_MONEY_NUMBER_FIELD',
      path: FILE,
      name: 'priceA',
      source: 'ADR-0018 M-18',
    } as const;
    expect(moneyNumberFieldRule(scan, [entry]).map((v) => v.specifier)).toEqual(['priceB']);
  });
});

describe('ARCH_MONEY_FLOAT_ARITHMETIC', () => {
  test('float parsing, rounding, toFixed and division of a minor-unit value are reported', () => {
    expect(
      floatFindings(
        [
          'declare const row: { amount_minor: string; fee: { amountMinor: number } };',
          'export const a = parseFloat(row.amount_minor);',
          'export const b = Number.parseFloat(row.amount_minor);',
          'export const c = Math.round(row.fee.amountMinor * 1.1);',
          'export const d = (row.fee.amountMinor / 100).toFixed(2);',
          "export const e = row['amount_minor'] as unknown as number / 100;",
          'export const f = Math.floor(row.fee.amountMinor);',
        ].join('\n'),
      ),
    ).toEqual([
      '2 amount_minor',
      '3 amount_minor',
      '4 amountMinor',
      '5 amountMinor',
      '5 amountMinor',
      '6 amount_minor',
      '7 amountMinor',
    ]);
  });

  test('the same operations on other values pass, and packages/money is exempt', () => {
    expect(
      floatFindings(
        'declare const rate: number;\nexport const x = Math.round(rate / 3).toFixed(1);\n',
      ),
    ).toEqual([]);
    expect(
      floatFindings(
        'declare const amountMinor: number;\nexport const x = amountMinor / 100;\n',
        'packages/money/src/format.ts',
      ),
    ).toEqual([]);
  });
});

describe('the M-18 allowlist', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');

  test('holds only the AI cost values, each naming a declaration that exists in its file', () => {
    for (const entry of MONEY_ALLOWLIST) {
      expect(entry.source).toBe('ADR-0018 M-18');
      expect(entry.path.startsWith('apps/ai-worker/src/'), entry.path).toBe(true);
      expect(readFileSync(resolve(repoRoot, entry.path), 'utf8')).toMatch(
        new RegExp(`\\b${entry.name}\\b`),
      );
    }
    expect(new Set(MONEY_ALLOWLIST.map((e) => e.name))).toEqual(
      new Set(['costMicroUsd', 'inputPerMillionTokens', 'outputPerMillionTokens']),
    );
  });
});
