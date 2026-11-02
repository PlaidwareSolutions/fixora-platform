import { randomUUID } from 'node:crypto';

import {
  DATABASE_COMMIT_UNKNOWN,
  DATABASE_UNAVAILABLE,
  type QueryParam,
  type QueryResult,
  type QueryRow,
  type Transaction,
} from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { describeError } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import type { FactInput, PropertyState } from '../../domain/aggregates/property.js';
import {
  type FactRow,
  INSERT_FACT_SQL,
  INSERT_IDENTIFIER_SQL,
  INSERT_PROVENANCE_SQL,
  SELECT_PROPERTY_SQL,
  UPDATE_PROPERTY_SQL,
  categorise,
  confidenceParam,
  propertyRepository,
  toFact,
} from './property-repository.js';

/**
 * Unit tests of the Property repository without PostgreSQL (FIX-HOME-001 decisions D9 to D11):
 * row mapping, the method surface (AC-05: no provenance update), input checks that fail before any
 * statement, and the AC-10 pass-through of a connection-class failure at every statement of a save
 * after the version update. The fake transaction answers by statement; the real-database paths are
 * the integration suites'.
 */

const ADDRESS_LINE = '4321 Unit Test Boulevard';
const SERIAL = 'SN-UNIT-TEST-7781';
const FACT_VALUE = 'value-unit-test-observed';

const userActor = { type: 'user', id: randomUUID() } as const;

function factInput(
  fields: Partial<FactInput> & Pick<FactInput, 'subject' | 'attribute' | 'value'>,
) {
  return {
    id: randomUUID(),
    status: 'INFERRED',
    provenance: {
      sourceType: 'USER_PROVIDED',
      sourceReference: null,
      observedAt: new Date('2026-10-01T12:00:00.000Z'),
      confidence: null,
      status: 'INFERRED',
      createdBy: userActor,
      supersedesFactId: null,
    },
    ...fields,
  } satisfies FactInput;
}

/** A first save of a fresh property: an address, a system and an item with origin facts, a serial and a value fact. */
function firstSave(propertyId: string): PropertyState {
  const systemId = randomUUID();
  const equipmentId = randomUUID();
  const serialFact = factInput({
    subject: { type: 'equipment', equipmentId },
    attribute: 'identifier.serial',
    value: null,
  });
  return {
    property: { id: propertyId, version: 1, status: 'DRAFT' },
    address: {
      line1: ADDRESS_LINE,
      line2: null,
      city: 'Houston',
      regionCode: 'TX',
      postalCode: '77001',
      countryCode: 'US',
    },
    systems: [{ id: systemId, categoryKey: 'water_heating' }],
    equipment: [{ id: equipmentId, systemId, categoryKey: 'tank_water_heater' }],
    identifiers: [{ factId: serialFact.id, equipmentId, identifierType: 'serial', value: SERIAL }],
    facts: [
      factInput({
        subject: { type: 'system', systemId },
        attribute: 'category',
        value: 'water_heating',
      }),
      factInput({
        subject: { type: 'equipment', equipmentId },
        attribute: 'category',
        value: 'tank_water_heater',
      }),
      serialFact,
      factInput({ subject: { type: 'property' }, attribute: 'roof_material', value: FACT_VALUE }),
    ],
  };
}

interface Fake {
  readonly tx: Transaction;
  readonly statements: string[];
  readonly params: (readonly QueryParam[])[];
}

/**
 * A transaction that answers the version update with version 2, the property read with a stored
 * DRAFT property and no children, and every write with one row; statement `failAt` (0-based)
 * rejects with `failure` instead.
 */
function fakeTransaction(propertyId: string, failAt = -1, failure?: Error): Fake {
  const statements: string[] = [];
  const params: (readonly QueryParam[])[] = [];
  const now = new Date();
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(
      sql: string,
      values?: readonly QueryParam[],
    ): Promise<QueryResult<Row>> {
      const index = statements.length;
      statements.push(sql);
      params.push(values ?? []);
      if (index === failAt) return Promise.reject(failure ?? new Error('failure'));
      const answer = (rows: readonly QueryRow[], rowCount = rows.length) =>
        Promise.resolve({ rows: rows as readonly Row[], rowCount });
      if (sql === UPDATE_PROPERTY_SQL) return answer([{ version: 2 }]);
      if (sql === SELECT_PROPERTY_SQL) {
        return answer([
          {
            id: propertyId,
            household_id: randomUUID(),
            status: 'DRAFT',
            status_changed_at: now,
            version: 2,
            created_at: now,
            updated_at: now,
          },
        ]);
      }
      if (sql.startsWith('SELECT')) return answer([]);
      return answer([], 1);
    },
  };
  return { tx, statements, params };
}

const fakeRow = (fields: Partial<FactRow> = {}): FactRow => ({
  id: randomUUID(),
  property_id: randomUUID(),
  subject_type: 'property',
  system_id: null,
  equipment_id: null,
  attribute: 'year_built',
  value: 1998,
  status: 'INFERRED',
  created_at: new Date('2026-10-02T00:00:00.000Z'),
  updated_at: new Date('2026-10-02T00:00:00.000Z'),
  source_type: 'AI_INFERRED',
  source_reference: 'document:2f0c2f7e-1d0a-4c43-9b2a-6c1b3d1f2e3a',
  observed_at: new Date('2026-10-01T00:00:00.000Z'),
  recorded_at: new Date('2026-10-02T00:00:00.000Z'),
  confidence: '0.123456789',
  provenance_status: 'INFERRED',
  created_by_type: 'user',
  created_by_id: randomUUID(),
  supersedes_fact_id: null,
  ...fields,
});

describe('FIX-HOME-001 D9 and D11: row mapping', () => {
  test('a fact row maps to a frozen fact with its provenance; numeric confidence text reads back as the number', () => {
    const row = fakeRow();
    const fact = toFact(row);
    expect(fact).toEqual({
      id: row.id,
      propertyId: row.property_id,
      subject: { type: 'property' },
      attribute: 'year_built',
      value: 1998,
      status: 'INFERRED',
      provenance: {
        sourceType: 'AI_INFERRED',
        sourceReference: 'document:2f0c2f7e-1d0a-4c43-9b2a-6c1b3d1f2e3a',
        observedAt: row.observed_at,
        recordedAt: row.recorded_at,
        confidence: 0.123456789,
        status: 'INFERRED',
        createdBy: { type: 'user', id: row.created_by_id },
        supersedesFactId: null,
      },
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
    expect(Object.isFrozen(fact)).toBe(true);
    expect(Object.isFrozen(fact.provenance)).toBe(true);
    expect(toFact(fakeRow({ confidence: null })).provenance.confidence).toBeNull();
  });

  test('system and equipment subjects map to their id', () => {
    const systemId = randomUUID();
    const equipmentId = randomUUID();
    expect(toFact(fakeRow({ subject_type: 'system', system_id: systemId })).subject).toEqual({
      type: 'system',
      systemId,
    });
    expect(
      toFact(fakeRow({ subject_type: 'equipment', equipment_id: equipmentId })).subject,
    ).toEqual({ type: 'equipment', equipmentId });
  });

  test('categorise adds the D5 category read from the provenance row', () => {
    expect(categorise(toFact(fakeRow())).category).toBe('INFERRED');
    expect(
      categorise(toFact(fakeRow({ source_type: 'USER_PROVIDED', status: 'SUPERSEDED' }))).category,
    ).toBe('USER_PROVIDED');
    expect(
      categorise(
        toFact(
          fakeRow({
            source_type: 'TECHNICIAN_CONFIRMED',
            provenance_status: 'TECHNICIAN_CONFIRMED',
          }),
        ),
      ).category,
    ).toBe('CONFIRMED');
  });

  test('D11: confidence is bound as the shortest decimal text, so numeric stores it unrounded', () => {
    expect(confidenceParam(null)).toBeNull();
    expect(confidenceParam(0.123456789)).toBe('0.123456789');
    expect(confidenceParam(1)).toBe('1');
    expect(Number(confidenceParam(1e-7))).toBe(1e-7);
  });
});

describe('FIX-HOME-001 AC-05 and D9: the repository surface', () => {
  test('exactly four methods: no provenance, identifier or fact-value update exists', () => {
    expect(Object.keys(propertyRepository).sort()).toEqual([
      'createProperty',
      'listFacts',
      'loadProperty',
      'saveProperty',
    ]);
    expect(Object.isFrozen(propertyRepository)).toBe(true);
  });

  test('malformed input is a TypeError before any statement, naming the field, never the value', async () => {
    const propertyId = randomUUID();
    const base = firstSave(propertyId);
    const [first, ...rest] = base.facts;
    if (first === undefined) throw new Error('fixture');
    const withProvenance = (provenance: Record<string, unknown>): PropertyState => ({
      ...base,
      facts: [{ ...first, provenance: { ...first.provenance, ...provenance } }, ...rest],
    });
    const cases: readonly [PropertyState, RegExp][] = [
      [withProvenance({ sourceType: 'HISTORICAL' }), /provenance\.sourceType/],
      [withProvenance({ observedAt: undefined }), /provenance\.observedAt/],
      [withProvenance({ status: undefined }), /provenance\.status/],
      [withProvenance({ createdBy: undefined }), /provenance\.createdBy is refused/],
      [
        withProvenance({ createdBy: { type: 'anonymous', id: randomUUID() } }),
        /ACTOR_ANONYMOUS_REFUSED/,
      ],
      [withProvenance({ confidence: 1.5 }), /provenance\.confidence/],
      [withProvenance({ sourceReference: 'a note about the owner' }), /sourceReference/],
      [withProvenance({ sourceReference: 'tel:7135551234' }), /sourceReference/],
      [withProvenance({ sourceReference: 'oidc:google/112233445566778899' }), /sourceReference/],
      [withProvenance({ sourceReference: 'contact:jane.doe' }), /sourceReference/],
      [
        { ...base, address: { ...base.address, line1: `${ADDRESS_LINE}\n` } } as PropertyState,
        /address\.line1/,
      ],
      [
        { ...base, address: { ...base.address, line1: `${ADDRESS_LINE}\uD800` } } as PropertyState,
        /address\.line1/,
      ],
      [
        {
          ...base,
          identifiers: [{ ...base.identifiers[0], value: `${SERIAL}\u0000` }],
        } as PropertyState,
        /identifiers\[0\]\.value/,
      ],
      [
        {
          ...base,
          identifiers: [{ ...base.identifiers[0], value: `${SERIAL}\uD800X` }],
        } as PropertyState,
        /identifiers\[0\]\.value/,
      ],
      [
        {
          ...base,
          facts: base.facts.map((fact, index) =>
            index === 3 ? { ...fact, value: `${FACT_VALUE}\uD800` } : fact,
          ),
        },
        /facts\[3\]\.value/,
      ],
      [{ ...base, property: { ...base.property, version: 0 } }, /version/],
      [{ ...base, facts: [...base.facts, base.facts[0]] } as PropertyState, /same id twice/],
    ];
    for (const [next, message] of cases) {
      const fake = fakeTransaction(propertyId);
      const error: unknown = await propertyRepository
        .saveProperty(fake.tx, next)
        .catch((caught: unknown) => caught);
      expect(error, String(message)).toBeInstanceOf(TypeError);
      expect(String(error)).toMatch(message);
      for (const secret of [ADDRESS_LINE, SERIAL, FACT_VALUE]) {
        expect(String(error)).not.toContain(secret);
      }
      expect(fake.statements).toEqual([]);
    }
  });

  test('a save writes provenance before its fact, and the identifier after both', async () => {
    const propertyId = randomUUID();
    const fake = fakeTransaction(propertyId);
    await propertyRepository.saveProperty(fake.tx, firstSave(propertyId));
    expect(fake.statements[0]).toBe(UPDATE_PROPERTY_SQL);
    const provenance = fake.statements.indexOf(INSERT_PROVENANCE_SQL);
    const fact = fake.statements.indexOf(INSERT_FACT_SQL);
    const identifier = fake.statements.indexOf(INSERT_IDENTIFIER_SQL);
    expect(provenance).toBeGreaterThan(0);
    expect(fact).toBe(provenance + 1);
    expect(identifier).toBeGreaterThan(fact);
  });
});

describe('FIX-HOME-001 AC-10: a connection lost during a save is never reported as success', () => {
  test.each([
    ['DATABASE_UNAVAILABLE', DATABASE_UNAVAILABLE],
    ['DATABASE_COMMIT_UNKNOWN', DATABASE_COMMIT_UNKNOWN],
  ])(
    '%s at any statement of a save passes through unchanged and carries no address, serial or value',
    async (_code, definition) => {
      const propertyId = randomUUID();
      const total = fakeTransaction(propertyId);
      await propertyRepository.saveProperty(total.tx, firstSave(propertyId));
      expect(total.statements.length).toBeGreaterThan(20);
      for (let failAt = 0; failAt < total.statements.length; failAt += 1) {
        const failure = new AppError(definition, { cause: new Error('Connection terminated') });
        const fake = fakeTransaction(propertyId, failAt, failure);
        const error: unknown = await propertyRepository
          .saveProperty(fake.tx, firstSave(propertyId))
          .catch((caught: unknown) => caught);
        expect(error, `statement ${String(failAt)}`).toBe(failure);
        expect(fake.statements).toHaveLength(failAt + 1);
        const text = JSON.stringify([error, describeError(error)]);
        for (const secret of [ADDRESS_LINE, SERIAL, FACT_VALUE]) expect(text).not.toContain(secret);
      }
    },
  );
});
