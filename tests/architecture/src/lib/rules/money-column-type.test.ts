import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { moneyColumnFindings, moneyColumnTypeRule } from './money-column-type.js';

/**
 * ARCH_MONEY_COLUMN_TYPE (ADR-0018 M-15; FIX-COM-001 D-27). Each probe adds one migration to the
 * clean fixture and holds the rule to its finding.
 */
const roots: string[] = [];
const run = (files: Record<string, string> = {}): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return moneyColumnTypeRule(scanWorkspace(root)).map(
    (v) => `${v.code} ${v.path ?? ''}:${String(v.line ?? '')} ${v.specifier ?? ''}`,
  );
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const FILE = 'platform/database/migrations/0099_probe.sql';
const table = (
  columns: string,
  constraints = "CONSTRAINT things_currency_supported CHECK (currency IN ('USD'))",
) =>
  [
    '-- owner: commerce',
    '-- a comment naming price numeric and amount_minor integer is ignored',
    'CREATE TABLE commerce.things (',
    '  id uuid PRIMARY KEY,',
    `  ${columns},`,
    "  currency text NOT NULL CONSTRAINT things_currency_check CHECK (currency ~ '^[A-Z]{3}$'),",
    `  ${constraints}`,
    ');',
    '',
  ].join('\n');
const finding = (column: string, line = 5) =>
  `ARCH_MONEY_COLUMN_TYPE ${FILE}:${String(line)} commerce.things.${column}`;

describe('ARCH_MONEY_COLUMN_TYPE', () => {
  test('the clean fixture (no migrations directory) and a conforming table pass', () => {
    expect(run()).toEqual([]);
    expect(
      run({
        [FILE]: table(
          'amount_minor bigint NOT NULL CONSTRAINT things_amount_minor_check CHECK (amount_minor BETWEEN 1 AND 9007199254740991),\n  rate_bps integer NOT NULL',
        ),
      }),
    ).toEqual([]);
  });

  test('a *_minor column that is not bigint, or not NOT NULL, is reported', () => {
    expect(run({ [FILE]: table('amount_minor integer NOT NULL') })).toEqual([
      finding('amount_minor'),
    ]);
    expect(run({ [FILE]: table('total_minor numeric(12, 2) NOT NULL') })).toEqual([
      finding('total_minor'),
    ]);
    expect(run({ [FILE]: table('amount_minor bigint') })).toEqual([finding('amount_minor')]);
  });

  test('a money-named column of a float, numeric, integer or money type is reported', () => {
    for (const definition of [
      'price numeric(10, 2) NOT NULL',
      'platform_fee real',
      'amount double precision',
      'fee_amount float8',
      'price_cents integer',
      'amount decimal',
      'refund_amount smallint',
    ]) {
      const column = definition.split(' ')[0] ?? '';
      expect(run({ [FILE]: table(definition) }), definition).toEqual([finding(column)]);
    }
  });

  test('a column of the money type is reported whatever its name', () => {
    expect(run({ [FILE]: table('balance money') })).toEqual([finding('balance')]);
  });

  test('a *_minor column in a table without both currency checks is reported', () => {
    const noSupported = table(
      'amount_minor bigint NOT NULL',
      'CONSTRAINT things_other_check CHECK (true)',
    );
    expect(run({ [FILE]: noSupported })).toEqual([finding('amount_minor')]);
    const noFormat = [
      '-- owner: commerce',
      'CREATE TABLE commerce.things (',
      '  amount_minor bigint NOT NULL,',
      '  currency text NOT NULL,',
      "  CONSTRAINT things_currency_supported CHECK (currency IN ('USD'))",
      ');',
    ].join('\n');
    expect(run({ [FILE]: noFormat })).toEqual([finding('amount_minor', 3)]);
    const noCurrency = [
      '-- owner: commerce',
      'CREATE TABLE commerce.things (',
      '  amount_minor bigint NOT NULL',
      ');',
    ].join('\n');
    expect(run({ [FILE]: noCurrency })).toEqual([
      finding('amount_minor', 3),
      finding('amount_minor', 3),
    ]);
  });

  test('a column added by ALTER TABLE is judged against the table across migrations', () => {
    const create = 'platform/database/migrations/0098_create.sql';
    const later = 'platform/database/migrations/0099_alter.sql';
    expect(
      run({
        [create]: table('amount_minor bigint NOT NULL'),
        [later]: 'ALTER TABLE commerce.things ADD COLUMN tip_minor bigint NOT NULL DEFAULT 0;\n',
      }),
    ).toEqual([]);
    expect(
      run({
        [create]: table('amount_minor bigint NOT NULL'),
        [later]: 'ALTER TABLE commerce.things ADD COLUMN tip_amount numeric(8,2);\n',
      }),
    ).toEqual([`ARCH_MONEY_COLUMN_TYPE ${later}:1 commerce.things.tip_amount`]);
  });

  test('the pure scan reports nothing for names that only look like money words', () => {
    expect(
      moneyColumnFindings([
        [
          FILE,
          'CREATE TABLE commerce.things (\n  feedback text,\n  priceless boolean,\n  amounts_seen integer\n);',
        ],
      ]),
    ).toEqual([]);
  });
});
