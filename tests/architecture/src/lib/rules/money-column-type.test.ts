import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import {
  MONEY_COLUMN_ALLOWLIST,
  moneyColumnFindings,
  moneyColumnTypeRule,
} from './money-column-type.js';

/**
 * ARCH_MONEY_COLUMN_TYPE (ADR-0018 M-4 to M-6, M-15; FIX-COM-001 D-27 and review m1). Each probe
 * adds migrations to the clean fixture and holds the rule to its findings.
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
const problems = (sql: string): string[] =>
  moneyColumnFindings([[FILE, sql]]).map((f) => `${String(f.line)} ${f.column}: ${f.problem}`);
const BOUND = 'CHECK (amount_minor BETWEEN 1 AND 9007199254740991)';
const table = (
  columns: string,
  constraints = "CONSTRAINT things_currency_supported CHECK (currency IN ('USD'))",
  name = 'commerce.things',
) =>
  [
    '-- owner: commerce',
    '-- a comment naming price numeric and amount_minor integer is ignored',
    `CREATE TABLE ${name} (`,
    '  id uuid PRIMARY KEY,',
    `  ${columns},`,
    "  currency text NOT NULL CONSTRAINT things_currency_check CHECK (currency ~ '^[A-Z]{3}$'),",
    `  ${constraints}`,
    ');',
    '',
  ].join('\n');
const finding = (column: string, line = 5, file = FILE) =>
  `ARCH_MONEY_COLUMN_TYPE ${file}:${String(line)} commerce.things.${column}`;
const GOOD = `amount_minor bigint NOT NULL CONSTRAINT things_amount_minor_check ${BOUND}`;

describe('ARCH_MONEY_COLUMN_TYPE', () => {
  test('the clean fixture (no migrations directory) and a conforming table pass', () => {
    expect(run()).toEqual([]);
    expect(
      run({ [FILE]: table(`${GOOD},\n  rate_bps integer NOT NULL,\n  platform_fee_id uuid`) }),
    ).toEqual([]);
  });

  test('a *_minor column that is not bigint, not NOT NULL, or has no M-6 bound CHECK is reported', () => {
    expect(run({ [FILE]: table(`amount_minor integer NOT NULL ${BOUND}`) })).toEqual([
      finding('amount_minor'),
    ]);
    expect(run({ [FILE]: table('total_minor numeric(12, 2) NOT NULL') })).toEqual([
      finding('total_minor'),
    ]);
    expect(run({ [FILE]: table(`amount_minor bigint ${BOUND}`) })).toEqual([
      finding('amount_minor'),
    ]);
    expect(problems(table('amount_minor bigint NOT NULL CHECK (amount_minor >= 0)'))).toEqual([
      '5 amount_minor: has no CHECK bounding it to ±9007199254740991 (M-6)',
    ]);
    // the bound may sit in a table constraint
    expect(
      run({
        [FILE]: table(
          'amount_minor bigint NOT NULL',
          `CONSTRAINT things_currency_supported CHECK (currency IN ('USD')),\n  CONSTRAINT things_amount_check ${BOUND}`,
        ),
      }),
    ).toEqual([]);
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
      'total_cost numeric',
    ]) {
      const column = definition.split(' ')[0] ?? '';
      expect(run({ [FILE]: table(definition) }), definition).toEqual([finding(column)]);
    }
  });

  test('M-4: a column named like money but not *_minor is reported, whatever its type; a *_id reference passes', () => {
    for (const definition of [
      'amount bigint NOT NULL',
      'fees text',
      'unit_prices jsonb',
      'cost_estimate bigint',
    ]) {
      const column = definition.split(' ')[0] ?? '';
      expect(run({ [FILE]: table(definition) }), definition).toEqual([finding(column)]);
    }
    expect(run({ [FILE]: table('processing_fee_id uuid NOT NULL') })).toEqual([]);
  });

  test('M-18: the stored AI cost is exempt from the M-4 name as a bigint in its two tables, and nowhere else', () => {
    expect(MONEY_COLUMN_ALLOWLIST.map((entry) => entry.column)).toEqual([
      'diagnosis.ai_provider_calls.cost_micro_usd',
      'diagnosis.label_read_calls.cost_ceiling_micro_usd',
    ]);
    const calls = (definition: string, name = 'diagnosis.ai_provider_calls') =>
      problems(table(definition, undefined, name));
    expect(calls('cost_micro_usd bigint')).toEqual([]);
    expect(calls('cost_ceiling_micro_usd bigint', 'diagnosis.label_read_calls')).toEqual([]);
    // the exemption is from the name only: a fractional or narrow type is still a finding
    for (const type of ['numeric(12, 6)', 'double precision', 'integer']) {
      expect(calls(`cost_micro_usd ${type}`), type).toHaveLength(1);
    }
    // another column of the table, and the same column name in another table, are not exempt
    expect(calls('total_cost bigint')).toHaveLength(1);
    expect(calls('cost_micro_usd bigint', 'diagnosis.other_calls')).toHaveLength(1);
    expect(calls('cost_micro_usd bigint', 'commerce.ai_provider_calls')).toHaveLength(1);
  });

  test('a column of the money type is reported whatever its name', () => {
    expect(run({ [FILE]: table('balance money') })).toEqual([finding('balance')]);
  });

  test('a *_minor column in a table without both currency checks is reported', () => {
    const noSupported = table(GOOD, 'CONSTRAINT things_other_check CHECK (true)');
    expect(run({ [FILE]: noSupported })).toEqual([finding('amount_minor')]);
    const noFormat = [
      '-- owner: commerce',
      'CREATE TABLE commerce.things (',
      `  amount_minor bigint NOT NULL ${BOUND},`,
      '  currency text NOT NULL,',
      "  CONSTRAINT things_currency_supported CHECK (currency IN ('USD'))",
      ');',
    ].join('\n');
    expect(run({ [FILE]: noFormat })).toEqual([finding('amount_minor', 3)]);
    const noCurrency = [
      '-- owner: commerce',
      'CREATE TABLE commerce.things (',
      `  amount_minor bigint NOT NULL ${BOUND}`,
      ');',
    ].join('\n');
    expect(run({ [FILE]: noCurrency })).toEqual([
      finding('amount_minor', 3),
      finding('amount_minor', 3),
    ]);
  });

  test('an unqualified table is judged too (review m1)', () => {
    expect(problems(table('price numeric', undefined, 'things'))).toEqual([
      '5 price: is a money column of type numeric; an amount is bigint minor units',
    ]);
  });

  test('a column added by ALTER TABLE is judged against the table across migrations', () => {
    const create = 'platform/database/migrations/0098_create.sql';
    const later = 'platform/database/migrations/0099_alter.sql';
    expect(
      run({
        [create]: table(GOOD),
        [later]:
          'ALTER TABLE commerce.things ADD COLUMN tip_minor bigint NOT NULL DEFAULT 0 CHECK (tip_minor BETWEEN 0 AND 9007199254740991);\n',
      }),
    ).toEqual([]);
    expect(
      run({
        [create]: table(GOOD),
        [later]: 'ALTER TABLE commerce.things ADD COLUMN tip_amount numeric(8,2);\n',
      }),
    ).toEqual([`ARCH_MONEY_COLUMN_TYPE ${later}:1 commerce.things.tip_amount`]);
  });

  test('ALTER COLUMN ... TYPE that turns an amount into a float or numeric is reported (review m1)', () => {
    const create = 'platform/database/migrations/0098_create.sql';
    const later = 'platform/database/migrations/0099_alter.sql';
    for (const change of [
      'ALTER TABLE commerce.things ALTER COLUMN amount_minor TYPE numeric(12,2);',
      'ALTER TABLE commerce.things ALTER amount_minor SET DATA TYPE double precision;',
    ]) {
      expect(run({ [create]: table(GOOD), [later]: `${change}\n` }), change).toEqual([
        `ARCH_MONEY_COLUMN_TYPE ${later}:1 commerce.things.amount_minor`,
      ]);
    }
    expect(
      run({
        [create]: table(GOOD),
        [later]: 'ALTER TABLE commerce.things ALTER COLUMN amount_minor TYPE bigint;\n',
      }),
    ).toEqual([]);
  });

  test('a domain is resolved to its base type; a domain over money is itself reported (review m1)', () => {
    const withDomain = `CREATE DOMAIN commerce.cents AS numeric(12, 2);\n${table('amount_minor commerce.cents NOT NULL')}`;
    expect(problems(withDomain)).toEqual([
      '6 amount_minor: is a money column of type numeric; an amount is bigint minor units',
    ]);
    expect(problems('CREATE DOMAIN commerce.cash AS money;\n')).toEqual([
      '1 commerce.cash: is a domain over the PostgreSQL money type',
    ]);
  });

  test('the pure scan reports nothing for names that only look like money words', () => {
    expect(
      moneyColumnFindings([
        [
          FILE,
          'CREATE TABLE commerce.things (\n  feedback text,\n  priceless boolean,\n  costume text\n);',
        ],
      ]),
    ).toEqual([]);
  });
});
