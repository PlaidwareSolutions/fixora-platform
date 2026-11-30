import { describe, expect, test } from 'vitest';

import {
  CONFIRMED_STATUSES,
  CONFIRMING_SOURCES,
  FACT_CATEGORIES,
  FACT_STATUSES,
  NON_CONFIRMING_SOURCES,
  SOURCE_REFERENCE_KINDS,
  SOURCE_TYPES,
  type FactStatus,
  confirmationRank,
  factCategory,
  factStatusChange,
  initialStatuses,
  isConfidence,
  isConfirmationActorType,
  isCurrentStatus,
  isFactStatus,
  isInitialStatus,
  isRefusedConfirmation,
  isSourceReference,
  isSourceType,
  supersedesWithPrecedence,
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

  test('the six section 5 fact statuses, EXPECTED/TEMPLATE spelled without the slash, and REPORTED (FIX-HOME-003 D3)', () => {
    expect(FACT_STATUSES).toEqual([
      'EXPECTED_TEMPLATE',
      'INFERRED',
      'REPORTED',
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

  test('D5: the category function is total over the 9 x 7 pairs and gives exactly one category each', () => {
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
    expect(pairs).toBe(63);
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
    // FIX-HOME-003 D3: the status a homeowner's statement is now stored with
    expect(factCategory('USER_PROVIDED', 'REPORTED')).toBe('USER_PROVIDED');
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
    // FIX-SVC-008 D-12: the work order a technician-confirmed fact was recorded on
    expect(SOURCE_REFERENCE_KINDS).toEqual(['document', 'template', 'work_order']);
    expect(Object.isFrozen(SOURCE_REFERENCE_KINDS)).toBe(true);
    for (const ok of [
      null,
      'document:2f0c2f7e-1d0a-4c43-9b2a-6c1b3d1f2e3a',
      'template:6c0d4f8e-3a1b-4c2d-8e9f-0a1b2c3d4e5f',
      'work_order:7a3b5c10-4d2e-4f60-8a1b-000000000030',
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

describe('FIX-HOME-003 D3, D4 and D8: the fact lifecycle tables', () => {
  const LIVE: readonly FactStatus[] = [
    'EXPECTED_TEMPLATE',
    'INFERRED',
    'REPORTED',
    'HUMAN_REVIEWED',
    'TECHNICIAN_CONFIRMED',
  ];

  test('D4: the initial statuses of each source; DISPUTED and SUPERSEDED are never asserted', () => {
    expect(
      Object.fromEntries(SOURCE_TYPES.map((source) => [source, initialStatuses(source)])),
    ).toEqual({
      USER_PROVIDED: ['REPORTED'],
      DOCUMENT_EXTRACTED: ['INFERRED', 'EXPECTED_TEMPLATE'],
      BUILDER_TEMPLATE: ['EXPECTED_TEMPLATE'],
      MANUFACTURER_DATA: ['INFERRED', 'EXPECTED_TEMPLATE'],
      PARTNER_DATA: ['INFERRED', 'EXPECTED_TEMPLATE'],
      AI_INFERRED: ['INFERRED', 'EXPECTED_TEMPLATE'],
      HUMAN_REVIEWED: ['HUMAN_REVIEWED'],
      TECHNICIAN_CONFIRMED: ['TECHNICIAN_CONFIRMED'],
      SYSTEM_DERIVED: ['INFERRED', 'EXPECTED_TEMPLATE'],
    });
    let accepted = 0;
    for (const source of SOURCE_TYPES) {
      expect(Object.isFrozen(initialStatuses(source))).toBe(true);
      for (const status of FACT_STATUSES) {
        const ok = isInitialStatus(source, status);
        if (ok) accepted += 1;
        // an initial pair never presents machine output as confirmed
        if (ok) expect(isRefusedConfirmation(source, status)).toBe(false);
      }
      expect(isInitialStatus(source, 'DISPUTED')).toBe(false);
      expect(isInitialStatus(source, 'SUPERSEDED')).toBe(false);
    }
    expect(accepted).toBe(14);
  });

  test('AC-07: a user statement starts REPORTED and reads as user-provided in every status it can reach', () => {
    expect(initialStatuses('USER_PROVIDED')).toEqual(['REPORTED']);
    for (const status of ['REPORTED', 'DISPUTED', 'SUPERSEDED'] as const) {
      expect(factCategory('USER_PROVIDED', status)).toBe('USER_PROVIDED');
    }
    for (const status of [
      'INFERRED',
      'EXPECTED_TEMPLATE',
      'HUMAN_REVIEWED',
      'TECHNICIAN_CONFIRMED',
    ] as const) {
      expect(isInitialStatus('USER_PROVIDED', status)).toBe(false);
    }
  });

  test('D4: the 7 x 7 in-place table: unchanged, any live status to DISPUTED, any but SUPERSEDED to SUPERSEDED; nothing else', () => {
    let allowed = 0;
    for (const from of FACT_STATUSES) {
      for (const to of FACT_STATUSES) {
        const change = factStatusChange(from, to);
        if (from === to) expect(change, `${from}->${to}`).toBe('unchanged');
        else if (from === 'SUPERSEDED') expect(change, `${from}->${to}`).toBeUndefined();
        else if (to === 'SUPERSEDED') expect(change, `${from}->${to}`).toBe('supersede');
        else if (to === 'DISPUTED') expect(change, `${from}->${to}`).toBe('dispute');
        else expect(change, `${from}->${to}`).toBeUndefined();
        if (change !== undefined && change !== 'unchanged') allowed += 1;
      }
    }
    // 5 live statuses to DISPUTED, 6 statuses to SUPERSEDED
    expect(allowed).toBe(11);
    for (const status of LIVE) expect(factStatusChange(status, 'DISPUTED')).toBe('dispute');
    // no move up the ladder in place (AC-05)
    expect(factStatusChange('INFERRED', 'HUMAN_REVIEWED')).toBeUndefined();
    expect(factStatusChange('REPORTED', 'TECHNICIAN_CONFIRMED')).toBeUndefined();
    expect(factStatusChange('DISPUTED', 'REPORTED')).toBeUndefined();
  });

  test('D5: every status but SUPERSEDED is current, DISPUTED included', () => {
    expect(FACT_STATUSES.filter(isCurrentStatus)).toEqual([...LIVE, 'DISPUTED']);
  });

  test('D7 and D8: confirmation ranks and the precedence of a confirmed predecessor', () => {
    expect(FACT_STATUSES.map(confirmationRank)).toEqual([0, 0, 0, 1, 2, 0, 0]);
    for (const predecessor of FACT_STATUSES) {
      for (const successor of FACT_STATUSES) {
        expect(
          supersedesWithPrecedence(predecessor, successor),
          `${predecessor}<-${successor}`,
        ).toBe(confirmationRank(successor) >= confirmationRank(predecessor));
      }
    }
    expect(supersedesWithPrecedence('TECHNICIAN_CONFIRMED', 'INFERRED')).toBe(false);
    expect(supersedesWithPrecedence('TECHNICIAN_CONFIRMED', 'HUMAN_REVIEWED')).toBe(false);
    expect(supersedesWithPrecedence('HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED')).toBe(true);
    expect(supersedesWithPrecedence('INFERRED', 'REPORTED')).toBe(true);
  });

  test('D4: a confirmation is recorded only by a user actor', () => {
    expect(isConfirmationActorType('user')).toBe(true);
    for (const other of ['system', 'anonymous', ''])
      expect(isConfirmationActorType(other)).toBe(false);
  });
});
