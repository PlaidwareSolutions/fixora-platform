import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { readReasonCode } from './runtime.js';
import {
  CREDENTIAL_REJECTION_REASONS,
  PAYMENT_READINESS_REASONS,
  TECHNICIAN_AVAILABILITY_REASONS,
  TECHNICIAN_REJECTION_REASONS,
  TECHNICIAN_SUSPENSION_REASONS,
} from '../../domain/value-objects/staff-reasons.js';

/**
 * Founder round 34 item 4 (G-OPSW-007-1 option A): the owner's provisional lists, checked by the
 * server. Each list is pinned here, `readReasonCode` refuses a well-formed code outside the list it
 * is given, and each of the four commands passes its own list (a source check, so a command cannot
 * silently fall back to the pattern only).
 */
describe('the Supply staff reason lists (founder round 34 item 4)', () => {
  test('are the owner’s codes, frozen', () => {
    expect(CREDENTIAL_REJECTION_REASONS).toEqual([
      'DOCUMENT_UNREADABLE',
      'DOCUMENT_EXPIRED',
      'NAME_MISMATCH',
      'WRONG_DOCUMENT_TYPE',
      'NOT_VERIFIABLE_WITH_ISSUER',
    ]);
    expect(PAYMENT_READINESS_REASONS).toEqual(['PAYEE_DETAILS_VERIFIED']);
    expect(TECHNICIAN_REJECTION_REASONS).toEqual([
      'REQUIREMENTS_NOT_MET',
      'BACKGROUND_CHECK_NOT_CLEARED',
      'APPLICATION_INCOMPLETE',
      'OUTSIDE_LAUNCH_AREA',
    ]);
    expect(TECHNICIAN_SUSPENSION_REASONS).toEqual([
      'CREDENTIAL_EXPIRED',
      'INSURANCE_LAPSED',
      'SAFETY_INCIDENT_UNDER_REVIEW',
      'COMPLAINT_UNDER_REVIEW',
      'CONTRACTOR_REQUEST',
    ]);
    for (const list of [
      CREDENTIAL_REJECTION_REASONS,
      PAYMENT_READINESS_REASONS,
      TECHNICIAN_REJECTION_REASONS,
      TECHNICIAN_SUSPENSION_REASONS,
      TECHNICIAN_AVAILABILITY_REASONS,
    ]) {
      expect(Object.isFrozen(list)).toBe(true);
    }
  });

  test('the reasons for a staff change of the available times are the engineering proposal, frozen', () => {
    expect(TECHNICIAN_AVAILABILITY_REASONS).toEqual([
      'TECHNICIAN_REQUEST',
      'CONTRACTOR_REQUEST',
      'TECHNICIAN_CANNOT_USE_APP',
      'TECHNICIAN_UNREACHABLE',
      'TIMES_ENTERED_IN_ERROR',
    ]);
  });

  test('readReasonCode refuses a code outside the given list, and keeps the pattern check without one', () => {
    expect(readReasonCode({ reason_code: 'NAME_MISMATCH' }, CREDENTIAL_REJECTION_REASONS)).toBe(
      'NAME_MISMATCH',
    );
    expect(() => readReasonCode({ reason_code: 'OTHER' }, CREDENTIAL_REJECTION_REASONS)).toThrow(
      expect.objectContaining({ code: 'SUPPLY_REQUEST_INVALID' }),
    );
    expect(() =>
      readReasonCode({ reason_code: 'not a code' }, CREDENTIAL_REJECTION_REASONS),
    ).toThrow(expect.objectContaining({ code: 'SUPPLY_REQUEST_INVALID' }));
    expect(readReasonCode({ reason_code: 'OTHER' })).toBe('OTHER');
  });

  test('each listed command passes its own list', () => {
    const source = (file: string): string =>
      readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    expect(source('credential-commands.ts')).toContain(
      'readReasonCode(body, CREDENTIAL_REJECTION_REASONS)',
    );
    const technician = source('technician-commands.ts');
    expect(technician).toContain('readReasonCode(body, PAYMENT_READINESS_REASONS)');
    expect(technician).toContain('readReasonCode(body, TECHNICIAN_REJECTION_REASONS)');
    expect(technician).toContain('readReasonCode(body, TECHNICIAN_AVAILABILITY_REASONS)');
    expect(technician).toMatch(
      /'suspendTechnician',\s*'technician\.suspend',\s*TECHNICIAN_SUSPENSION_REASONS,/,
    );
  });
});
