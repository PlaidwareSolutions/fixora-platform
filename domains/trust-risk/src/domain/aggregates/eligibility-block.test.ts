import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { describe, expect, test } from 'vitest';

import { USER } from '../value-objects/fixtures.test-support.js';
import {
  CLEAR_REASON_PAIRING,
  CREDENTIAL_BLOCK_REASON_CODES,
  ELIGIBILITY_BLOCK_CLEAR_REASON_CODES,
  ELIGIBILITY_BLOCK_REASON_CODES,
  ELIGIBILITY_BLOCK_STATUSES,
  ELIGIBILITY_BLOCK_SUBJECT_TYPES,
  eligibilityBlockClear,
  eligibilityBlockSubject,
  isClearReasonAllowed,
  isCredentialBlockReasonCode,
  isEligibilityBlockClearReasonCode,
  isEligibilityBlockReasonCode,
  isEligibilityBlockStatus,
  isEligibilityBlockSubjectType,
  newEligibilityBlock,
} from './eligibility-block.js';

/*
 * FIX-RISK-010 unit tests: block construction and validation (decisions D-1 to D-5). The sets are
 * closed, the subject is a plain reference, and no field can carry free text or a duration.
 */

const TECHNICIAN = '5E7D1C2B-3A4F-4B6C-9D8E-000000005121';
const CREDENTIAL = '5e7d1c2b-3a4f-4b6c-9d8e-000000005101';
const EVENT = '0f6a9a3e-6c2b-4f0e-9b1a-000000520701';
const OPERATION = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
const CONSUMER = {
  type: 'system' as const,
  id: systemActorId('trust-risk.credential-expired', SYSTEM_ACTORS),
};

const input = {
  subject: { type: 'technician', id: TECHNICIAN },
  reasonCode: 'CREDENTIAL_EXPIRED',
  sourceEvent: { id: EVENT, type: 'fixora.marketplace_supply.credential_expired' },
  causeId: CREDENTIAL,
  operationId: OPERATION,
  createdBy: CONSUMER,
};

describe('FIX-RISK-010 D-1 to D-5: block construction', () => {
  test('the sets are closed', () => {
    expect(ELIGIBILITY_BLOCK_SUBJECT_TYPES).toEqual(['technician', 'contractor']);
    expect(ELIGIBILITY_BLOCK_REASON_CODES).toEqual([
      'CREDENTIAL_EXPIRED',
      'INSURANCE_EXPIRED',
      'MANUAL_STAFF_BLOCK',
    ]);
    expect(CREDENTIAL_BLOCK_REASON_CODES).toEqual(['CREDENTIAL_EXPIRED', 'INSURANCE_EXPIRED']);
    expect(ELIGIBILITY_BLOCK_CLEAR_REASON_CODES).toEqual([
      'CREDENTIAL_RENEWED',
      'ISSUED_IN_ERROR',
      'MANUAL_STAFF_CLEAR',
    ]);
    // section 5: ACTIVE -> CLEARED / EXPIRED; EXPIRED is in the set and has no writer (D-5)
    expect(ELIGIBILITY_BLOCK_STATUSES).toEqual(['ACTIVE', 'CLEARED', 'EXPIRED']);
    for (const value of ['household', 'Technician', '']) {
      expect(isEligibilityBlockSubjectType(value)).toBe(false);
    }
    for (const value of ['credential_expired', 'CREDENTIAL_REVOKED', 'ANYTHING', '']) {
      expect(isEligibilityBlockReasonCode(value)).toBe(false);
    }
    for (const value of ['MANUAL_STAFF_BLOCK', 'CREDENTIAL_EXPIRED_X', 42, undefined]) {
      expect(isCredentialBlockReasonCode(value)).toBe(false);
    }
    for (const value of ['CREDENTIAL_EXPIRED', 'MANUAL_STAFF_BLOCK', '', 'OTHER']) {
      expect(isEligibilityBlockClearReasonCode(value)).toBe(false);
    }
    for (const value of ['active', 'RELEASED', '']) {
      expect(isEligibilityBlockStatus(value)).toBe(false);
    }
  });

  test('a credential block is frozen, its ids lower-cased, and it names no duration', () => {
    const block = newEligibilityBlock(input);
    expect(block).toEqual({
      subject: { type: 'technician', id: TECHNICIAN.toLowerCase() },
      reasonCode: 'CREDENTIAL_EXPIRED',
      sourceEvent: { id: EVENT, type: 'fixora.marketplace_supply.credential_expired' },
      causeId: CREDENTIAL,
      operationId: OPERATION,
      createdBy: CONSUMER,
    });
    expect(Object.isFrozen(block)).toBe(true);
    expect(Object.isFrozen(block.subject)).toBe(true);
    expect(Object.keys(block).some((key) => /expir|until|duration|ends/i.test(key))).toBe(false);
  });

  test('a manual block has no source event and no cause', () => {
    const block = newEligibilityBlock({
      subject: { type: 'contractor', id: TECHNICIAN },
      reasonCode: 'MANUAL_STAFF_BLOCK',
      operationId: OPERATION,
      createdBy: USER,
    });
    expect(block.sourceEvent).toBeNull();
    expect(block.causeId).toBeNull();
    expect(block.subject.type).toBe('contractor');
  });

  test.each([
    ['not an object', 'block'],
    ['an unknown reason code', { ...input, reasonCode: 'CREDENTIAL_REVOKED' }],
    ['free text as a reason code', { ...input, reasonCode: 'the licence lapsed in May' }],
    ['an unknown subject type', { ...input, subject: { type: 'household', id: TECHNICIAN } }],
    [
      'a subject id that is not a uuid',
      { ...input, subject: { type: 'technician', id: 'tech-1' } },
    ],
    ['a cause that is not a uuid', { ...input, causeId: 'cred-1' }],
    [
      'a source event with a bad type',
      { ...input, sourceEvent: { id: EVENT, type: 'Credential' } },
    ],
    ['a source event with a bad id', { ...input, sourceEvent: { id: 'x', type: 'fixora.a.b' } }],
    ['an operation id that is not a uuid', { ...input, operationId: 'op' }],
    ['no actor', { ...input, createdBy: undefined }],
    [
      'an anonymous actor',
      { ...input, createdBy: { type: 'system', id: SYSTEM_ACTORS.entries[0]?.actor_id } },
    ],
    ['an unregistered system actor', { ...input, createdBy: { type: 'system', id: OPERATION } }],
  ])('refuses %s with a TypeError that echoes no value', (_name, bad) => {
    let error: unknown;
    try {
      newEligibilityBlock(bad);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).not.toContain('the licence lapsed');
    expect((error as Error).message).not.toContain('tech-1');
  });

  test('a subject reference is checked on its own', () => {
    expect(eligibilityBlockSubject({ type: 'contractor', id: TECHNICIAN }, 'subject')).toEqual({
      type: 'contractor',
      id: TECHNICIAN.toLowerCase(),
    });
    expect(() => eligibilityBlockSubject({ type: 'contractor' }, 'subject')).toThrow(TypeError);
    expect(() => eligibilityBlockSubject(null, 'subject')).toThrow(TypeError);
  });

  test('a clear takes a closed reason code, a valid instant and a registered actor', () => {
    const clear = eligibilityBlockClear({
      blockId: CREDENTIAL,
      reasonCode: 'CREDENTIAL_RENEWED',
      operationId: OPERATION,
      clearedBy: USER,
      at: new Date('2026-11-09T09:30:00.000Z'),
    });
    expect(clear.reasonCode).toBe('CREDENTIAL_RENEWED');
    expect(Object.isFrozen(clear)).toBe(true);
    const base = {
      blockId: CREDENTIAL,
      reasonCode: 'CREDENTIAL_RENEWED',
      operationId: OPERATION,
      clearedBy: USER,
      at: new Date(),
    };
    expect(() => eligibilityBlockClear({ ...base, reasonCode: 'CREDENTIAL_EXPIRED' })).toThrow(
      TypeError,
    );
    expect(() => eligibilityBlockClear({ ...base, reasonCode: 'because' })).toThrow(TypeError);
    expect(() => eligibilityBlockClear({ ...base, at: new Date('x') })).toThrow(TypeError);
    expect(() => eligibilityBlockClear({ ...base, at: '2026-11-09' })).toThrow(TypeError);
    expect(() => eligibilityBlockClear({ ...base, blockId: 'b' })).toThrow(TypeError);
    expect(() => eligibilityBlockClear({ ...base, operationId: 'o' })).toThrow(TypeError);
    expect(() => eligibilityBlockClear({ ...base, clearedBy: { type: 'user', id: 'u' } })).toThrow(
      TypeError,
    );
    expect(() => eligibilityBlockClear(null)).toThrow(TypeError);
  });
});

describe('FIX-RISK-012 D-3: which clear reason may clear which block', () => {
  const allowed: readonly [string, string][] = [
    ['CREDENTIAL_EXPIRED', 'CREDENTIAL_RENEWED'],
    ['CREDENTIAL_EXPIRED', 'ISSUED_IN_ERROR'],
    ['CREDENTIAL_EXPIRED', 'MANUAL_STAFF_CLEAR'],
    ['INSURANCE_EXPIRED', 'CREDENTIAL_RENEWED'],
    ['INSURANCE_EXPIRED', 'ISSUED_IN_ERROR'],
    ['INSURANCE_EXPIRED', 'MANUAL_STAFF_CLEAR'],
    ['MANUAL_STAFF_BLOCK', 'ISSUED_IN_ERROR'],
    ['MANUAL_STAFF_BLOCK', 'MANUAL_STAFF_CLEAR'],
  ];

  test('the table over all nine pairs: eight fit, a renewal does not clear a manual block', () => {
    const fitting: string[] = [];
    for (const block of ELIGIBILITY_BLOCK_REASON_CODES) {
      for (const clear of ELIGIBILITY_BLOCK_CLEAR_REASON_CODES) {
        if (isClearReasonAllowed(block, clear)) fitting.push(`${block}/${clear}`);
      }
    }
    expect(fitting.sort()).toEqual(allowed.map(([b, c]) => `${b}/${c}`).sort());
    expect(isClearReasonAllowed('MANUAL_STAFF_BLOCK', 'CREDENTIAL_RENEWED')).toBe(false);
  });

  test('the table names every block reason and only known clear reasons, and is frozen', () => {
    expect(Object.keys(CLEAR_REASON_PAIRING).sort()).toEqual(
      [...ELIGIBILITY_BLOCK_REASON_CODES].sort(),
    );
    for (const reasons of Object.values(CLEAR_REASON_PAIRING)) {
      expect(Object.isFrozen(reasons)).toBe(true);
      for (const reason of reasons) expect(isEligibilityBlockClearReasonCode(reason)).toBe(true);
    }
    expect(Object.isFrozen(CLEAR_REASON_PAIRING)).toBe(true);
  });
});
