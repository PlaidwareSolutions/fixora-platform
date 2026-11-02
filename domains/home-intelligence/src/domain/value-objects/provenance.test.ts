import { describe, expect, test } from 'vitest';

import {
  CONFIRMED_STATUSES,
  CONFIRMING_SOURCES,
  FACT_CATEGORIES,
  FACT_STATUSES,
  NON_CONFIRMING_SOURCES,
  SOURCE_REFERENCE_KINDS,
  SOURCE_TYPES,
  factCategory,
  isConfidence,
  isFactStatus,
  isRefusedConfirmation,
  isSourceReference,
  isSourceType,
} from './provenance.js';

describe('FIX-HOME-001 D5 and D11: provenance value types', () => {
  test('the nine Constitution section 8 source types, frozen, in order', () => {
    expect(SOURCE_TYPES).toEqual([
      'USER_PROVIDED',
      'DOCUMENT_EXTRACTED',
      'BUILDER_TEMPLATE',
      'MANUFACTURER_DATA',
      'PARTNER_DATA',
      'AI_INFERRED',
      'HUMAN_REVIEWED',
      'TECHNICIAN_CONFIRMED',
      'SYSTEM_DERIVED',
    ]);
    expect(Object.isFrozen(SOURCE_TYPES)).toBe(true);
    for (const source of SOURCE_TYPES) expect(isSourceType(source)).toBe(true);
    for (const other of ['user_provided', 'HISTORICAL', '', null, 1]) {
      expect(isSourceType(other)).toBe(false);
    }
  });

  test('the six section 5 fact statuses, EXPECTED/TEMPLATE spelled without the slash', () => {
    expect(FACT_STATUSES).toEqual([
      'EXPECTED_TEMPLATE',
      'INFERRED',
      'HUMAN_REVIEWED',
      'TECHNICIAN_CONFIRMED',
      'DISPUTED',
      'SUPERSEDED',
    ]);
    expect(Object.isFrozen(FACT_STATUSES)).toBe(true);
    for (const status of FACT_STATUSES) expect(isFactStatus(status)).toBe(true);
    for (const other of ['EXPECTED/TEMPLATE', 'CONFIRMED', 'HISTORICAL', undefined]) {
      expect(isFactStatus(other)).toBe(false);
    }
  });

  test('confirming and non-confirming sources partition the sources other than USER_PROVIDED', () => {
    expect([...CONFIRMING_SOURCES, ...NON_CONFIRMING_SOURCES, 'USER_PROVIDED'].sort()).toEqual(
      [...SOURCE_TYPES].sort(),
    );
    expect(CONFIRMED_STATUSES).toEqual(['HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED']);
  });

  test('D5: the category function is total over the 9 x 6 pairs and gives exactly one category each', () => {
    let pairs = 0;
    const seen = new Set<string>();
    for (const source of SOURCE_TYPES) {
      for (const status of FACT_STATUSES) {
        const category = factCategory(source, status);
        expect(FACT_CATEGORIES).toContain(category);
        expect(factCategory(source, status)).toBe(category); // pure
        seen.add(category);
        pairs += 1;
      }
    }
    expect(pairs).toBe(54);
    expect([...seen].sort()).toEqual([...FACT_CATEGORIES].sort());
  });

  test('D5 rules, in order: user-provided, then confirming source, then template, then inferred', () => {
    for (const status of FACT_STATUSES) {
      expect(factCategory('USER_PROVIDED', status)).toBe('USER_PROVIDED');
      expect(factCategory('HUMAN_REVIEWED', status)).toBe('CONFIRMED');
      expect(factCategory('TECHNICIAN_CONFIRMED', status)).toBe('CONFIRMED');
      expect(factCategory('BUILDER_TEMPLATE', status)).toBe('TEMPLATE_DERIVED');
    }
    for (const source of NON_CONFIRMING_SOURCES) {
      expect(factCategory(source, 'EXPECTED_TEMPLATE')).toBe('TEMPLATE_DERIVED');
      if (source === 'BUILDER_TEMPLATE') continue;
      for (const status of FACT_STATUSES.filter((s) => s !== 'EXPECTED_TEMPLATE')) {
        expect(factCategory(source, status)).toBe('INFERRED');
      }
    }
  });

  test('D5: a confirmed status on a non-confirming source never maps to CONFIRMED, and storage refuses the pair', () => {
    for (const source of SOURCE_TYPES) {
      for (const status of FACT_STATUSES) {
        const refused = isRefusedConfirmation(source, status);
        expect(refused).toBe(
          NON_CONFIRMING_SOURCES.includes(source) && CONFIRMED_STATUSES.includes(status),
        );
        if (NON_CONFIRMING_SOURCES.includes(source)) {
          expect(factCategory(source, status)).not.toBe('CONFIRMED');
        }
      }
    }
    // a homeowner's statement is never confirmed, whatever status FIX-HOME-003 gives it
    expect(isRefusedConfirmation('USER_PROVIDED', 'TECHNICIAN_CONFIRMED')).toBe(false);
    expect(factCategory('USER_PROVIDED', 'TECHNICIAN_CONFIRMED')).toBe('USER_PROVIDED');
  });

  test('the four Phase C exit-gate fixtures map as recorded in the plan', () => {
    expect(factCategory('USER_PROVIDED', 'INFERRED')).toBe('USER_PROVIDED');
    expect(factCategory('AI_INFERRED', 'INFERRED')).toBe('INFERRED');
    expect(factCategory('BUILDER_TEMPLATE', 'EXPECTED_TEMPLATE')).toBe('TEMPLATE_DERIVED');
    expect(factCategory('TECHNICIAN_CONFIRMED', 'TECHNICIAN_CONFIRMED')).toBe('CONFIRMED');
  });

  test('D11: confidence is null or a finite number from 0 to 1, with no threshold', () => {
    for (const ok of [null, 0, 1, 0.5, 0.123456789, 1e-7]) expect(isConfidence(ok)).toBe(true);
    for (const bad of [-0.01, 1.0001, Number.NaN, Infinity, '0.5', undefined]) {
      expect(isConfidence(bad)).toBe(false);
    }
  });

  test('D11: a source reference is null or an internal kind and a uuid, never free text', () => {
    expect(SOURCE_REFERENCE_KINDS).toEqual(['document', 'template']);
    expect(Object.isFrozen(SOURCE_REFERENCE_KINDS)).toBe(true);
    for (const ok of [
      null,
      'document:2f0c2f7e-1d0a-4c43-9b2a-6c1b3d1f2e3a',
      'template:6c0d4f8e-3a1b-4c2d-8e9f-0a1b2c3d4e5f',
    ]) {
      expect(isSourceReference(ok)).toBe(true);
    }
    for (const bad of [
      'free text',
      'Document:1',
      'document:',
      ':x',
      'document:has space',
      `document:${'x'.repeat(201)}`,
      undefined,
      // payloads that identify a person: refused, because provenance can never be deleted (D2)
      'tel:7135551234',
      'oidc:google/112233445566778899',
      'contact:jane.doe',
      'mailto:jane.doe',
      'partner_feed:a/b.c-1',
      // an internal kind with anything but one lowercase canonical uuid
      'document:jane.doe',
      'document:2F0C2F7E-1D0A-4C43-9B2A-6C1B3D1F2E3A',
      'document:2f0c2f7e-1d0a-4c43-9b2a-6c1b3d1f2e3a/7135551234',
      'document:2f0c2f7e-1d0a-4c43-9b2a-6c1b3d1f2e3a\n',
      // a uuid under a kind outside the closed set
      'user:2f0c2f7e-1d0a-4c43-9b2a-6c1b3d1f2e3a',
    ]) {
      expect(isSourceReference(bad), String(bad)).toBe(false);
    }
  });
});
