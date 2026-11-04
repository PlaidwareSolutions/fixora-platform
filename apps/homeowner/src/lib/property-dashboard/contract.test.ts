import { describe, expect, it } from 'vitest';

import { doc, schema, validate } from './contract-schema.test-support';
import { CATEGORY_FACTS, equipment, fact, property, twin } from './fixtures.test-support';
import { STATUS_WORDS } from './provenance';

describe('FIX-HO-003 contract', () => {
  it('relies on the six read operations, all GET with bearer auth', () => {
    const ops = new Map<string, string>();
    for (const [path, methods] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        ops.set(op.operationId, `${method}:${path}:${JSON.stringify(op.security ?? null)}`);
      }
    }
    for (const id of [
      'listProperties',
      'getProperty',
      'getPropertyTwin',
      'listEquipment',
      'getEquipment',
      'getProvenanceHistory',
    ]) {
      expect(ops.get(id), id).toMatch(/^get:/);
      expect(ops.get(id), id).toContain('bearerAuth');
    }
  });

  it('validates the fixtures against the generated schema, one per category and status', () => {
    expect(validate(schema('PropertyTwinResponse'), twin)).toEqual([]);
    expect(validate(schema('PropertyResponse'), property)).toEqual([]);
    expect(validate(schema('EquipmentResponse'), equipment)).toEqual([]);
    for (const f of CATEGORY_FACTS) expect(validate(schema('FactResponse'), f)).toEqual([]);
    for (const status of Object.keys(STATUS_WORDS)) {
      expect(
        validate(
          schema('FactResponse'),
          fact({ status: status as never, disputed: status === 'DISPUTED' }),
        ),
        status,
      ).toEqual([]);
    }
  });

  it('rejects a fixture outside the contract (the validator is not vacuous)', () => {
    expect(
      validate(schema('FactResponse'), { ...fact({}), category: 'VERIFIED' }).length,
    ).toBeGreaterThan(0);
    expect(validate(schema('FactResponse'), { ...fact({}), extra: 1 }).length).toBeGreaterThan(0);
  });
});
