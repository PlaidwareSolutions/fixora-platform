import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  CREDENTIAL_KIND_LABEL,
  CREDENTIAL_STATUS_LABEL,
  ELIGIBILITY_REASON_WORDS,
  TECHNICIAN_STATUS_LABEL,
  TECHNICIAN_STATUS_NOTE,
  dateOf,
  labelOf,
  shortId,
  toneOf,
} from './technician-status';

/** The contract the server publishes (generated from contracts/api/openapi.yaml). */
const CONTRACT = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
    'utf8',
  ),
) as {
  components: { schemas: Record<string, { properties: Record<string, { enum?: string[] }> }> };
};

const enumOf = (schema: string, property: string): string[] =>
  CONTRACT.components.schemas[schema]?.properties[property]?.enum ?? [];

/** The closed list of reasons, read from the domain that answers them. */
const REASONS = (() => {
  const source = readFileSync(
    join(
      import.meta.dirname,
      '../../../../domains/marketplace-supply/src/domain/state-machines/eligibility.ts',
    ),
    'utf8',
  );
  const list = /ELIGIBILITY_REASONS = Object\.freeze\(\[([^\]]*)\]/.exec(source)?.[1] ?? '';
  return [...list.matchAll(/'([A-Z_]+)'/g)].map((match) => match[1] ?? '');
})();

describe('status copy is pinned to the OpenAPI enums (FIX-CON-003)', () => {
  it('names every technician status of the contract, and nothing else', () => {
    const published = enumOf('TechnicianResponse', 'status');
    expect(published.length).toBeGreaterThan(5);
    expect(Object.keys(TECHNICIAN_STATUS_LABEL).sort()).toEqual([...published].sort());
  });

  it('explains every technician status, and every reason a technician cannot take jobs', () => {
    expect(Object.keys(TECHNICIAN_STATUS_NOTE).sort()).toEqual(
      Object.keys(TECHNICIAN_STATUS_LABEL).sort(),
    );
    expect(REASONS.length).toBeGreaterThan(5);
    expect(Object.keys(ELIGIBILITY_REASON_WORDS).sort()).toEqual([...REASONS].sort());
  });

  it('says of an ended record that the person cannot start again yet', () => {
    for (const status of ['REJECTED', 'INACTIVE'] as const)
      expect(TECHNICIAN_STATUS_NOTE[status]).toContain('cannot start again at your company yet');
  });

  it('names every credential status and kind of the contract, and nothing else', () => {
    expect(Object.keys(CREDENTIAL_STATUS_LABEL).sort()).toEqual(
      [...enumOf('SupplyCredentialResponse', 'status')].sort(),
    );
    expect(Object.keys(CREDENTIAL_KIND_LABEL).sort()).toEqual(
      [...enumOf('SupplyCredentialResponse', 'kind')].sort(),
    );
  });

  it('gives every value a distinct, non-empty label', () => {
    for (const table of [TECHNICIAN_STATUS_LABEL, CREDENTIAL_STATUS_LABEL, CREDENTIAL_KIND_LABEL]) {
      const labels = Object.values(table);
      expect(labels.every((label) => label.trim().length > 0)).toBe(true);
      expect(new Set(labels).size).toBe(labels.length);
    }
  });

  it('shows a value it does not know as unknown, never raw and never from the prototype', () => {
    expect(labelOf(TECHNICIAN_STATUS_LABEL, 'ACTIVE')).toBe('Active');
    expect(labelOf(TECHNICIAN_STATUS_LABEL, 'SOMETHING_NEW')).toBe('Unknown status');
    expect(labelOf(TECHNICIAN_STATUS_LABEL, 'constructor')).toBe('Unknown status');
  });

  it('tints only a status it knows, and never one from the prototype', () => {
    expect(toneOf('ACTIVE')).toBe('good');
    expect(toneOf('SUBMITTED')).toBeUndefined();
    expect(toneOf('SOMETHING_NEW')).toBeUndefined();
    expect(toneOf('constructor')).toBeUndefined();
  });

  it('formats an instant as its UTC date and a reference as eight characters', () => {
    expect(dateOf('2026-11-01T23:59:00.000Z')).toBe('Nov 1, 2026');
    expect(dateOf('garbage')).toBe('');
    expect(dateOf('2026-13-45T00:00:00Z')).toBe('');
    expect(shortId('0a1b2c3d-1111-4111-8111-111111111111')).toBe('0a1b2c3d');
  });
});
