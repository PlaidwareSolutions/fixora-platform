import { AppError, createErrorCatalog } from '@fixora/platform-errors';
import { describeError } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  POLICY_CONTEXT_INVALID,
  POLICY_DECISION_OPERATION_MISMATCH,
  POLICY_SCOPE_CONFLICT,
  POLICY_SCOPE_INVALID,
  POLICY_VERSION_TRANSITION_INVALID,
  POLICY_VERSION_VALUES_INVALID,
  RISK_ERRORS,
  RISK_WRITE_REJECTED,
} from './risk-errors.js';

const FOUNDATION_CODES = ['POLICY_SCOPE_INVALID', 'RISK_WRITE_REJECTED'];

const LIFECYCLE_CODES = [
  'POLICY_VERSION_TRANSITION_INVALID',
  'POLICY_VERSION_IMMUTABLE',
  'POLICY_VERSION_VALUES_INVALID',
  'POLICY_APPROVAL_SEPARATION_REQUIRED',
  'POLICY_EFFECTIVE_WINDOW_INVALID',
  'POLICY_SCOPE_CONFLICT',
  'RISK_TRANSITION_REASON_REQUIRED',
  'RISK_ACTOR_NOT_PERMITTED',
  'POLICY_NOT_DECLARED',
  'POLICY_DEFINITION_NOT_FOUND',
  'POLICY_VERSION_NOT_FOUND',
  'POLICY_DECISION_NOT_FOUND',
  'RETENTION_HOLD_NOT_FOUND',
  'RETENTION_HOLD_TRANSITION_INVALID',
];

const APPLICATION_CODES = ['POLICY_CONTEXT_INVALID', 'POLICY_DECISION_OPERATION_MISMATCH'];

const AUTHORING_CODES = [
  'RISK_REQUEST_INVALID',
  'RISK_INPUT_SOURCE_UNAVAILABLE',
  'RETENTION_HOLD_SUBJECT_UNKNOWN',
];

const ELIGIBILITY_CODES = ['ELIGIBILITY_BLOCK_NOT_FOUND', 'ELIGIBILITY_BLOCK_TRANSITION_INVALID'];
// FIX-RISK-014 D-4
const STAFF_ROUTE_CODES = ['ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN', 'ELIGIBILITY_BLOCK_ALREADY_ACTIVE'];
const OVERRIDE_CODES = [
  'ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH',
  'OVERRIDE_CONTRACTOR_PERSON_REFUSED',
  'OVERRIDE_SCOPE_UNKNOWN',
  'OVERRIDE_REINSTATEMENT_STATE_INVALID',
  'OVERRIDE_NEW_ONBOARDING_REQUIRED',
  'OVERRIDE_ELIGIBILITY_CHECK_FAILED',
];
const INCIDENT_CODES = [
  'INCIDENT_REASONS_NOT_APPROVED',
  'INCIDENT_REASON_NOT_LISTED',
  'INCIDENT_OCCURRED_AT_INVALID',
  'INCIDENT_WORK_ORDER_UNKNOWN',
  'INCIDENT_NOT_FOUND',
];
const COMPLAINT_CODES = [
  'COMPLAINT_CATEGORIES_NOT_APPROVED',
  'COMPLAINT_CATEGORY_NOT_LISTED',
  'COMPLAINT_WORK_ORDER_UNKNOWN',
  'COMPLAINT_NOT_FOUND',
  'COMPLAINT_TRANSITION_INVALID',
];
const CLAIM_CODES = [
  'CLAIM_NOT_FOUND',
  'CLAIM_WORK_ORDER_UNKNOWN',
  'CLAIM_INCIDENT_UNKNOWN',
  'CLAIM_INCIDENT_MISMATCH',
  'CLAIM_EVIDENCE_REFERENCE_UNKNOWN',
  'CLAIM_EVIDENCE_ALREADY_RECORDED',
  'CLAIM_TRANSITION_INVALID',
  'CLAIM_DECISION_SEPARATION_REQUIRED',
  'CLAIM_OUTCOMES_NOT_APPROVED',
  'CLAIM_OUTCOME_NOT_LISTED',
  // founder round 25 (FIX-RISK-009 plan section 12, R25-6)
  'POLICY_TEST_VALUES_NOT_PERMITTED',
  // the withdrawal plan, Part B (founder round 25, OD-RISK-009-04)
  'CLAIM_WITHDRAWAL_SEPARATION_REQUIRED',
];

function ownerOf(code: string): string {
  if (FOUNDATION_CODES.includes(code)) return 'FIX-RISK-001';
  if (AUTHORING_CODES.includes(code)) return 'FIX-RISK-005';
  if (ELIGIBILITY_CODES.includes(code)) return 'FIX-RISK-010';
  if (STAFF_ROUTE_CODES.includes(code)) return 'FIX-RISK-014';
  if (OVERRIDE_CODES.includes(code)) return 'FIX-RISK-012';
  if (INCIDENT_CODES.includes(code)) return 'FIX-RISK-007';
  if (COMPLAINT_CODES.includes(code)) return 'FIX-RISK-008';
  if (CLAIM_CODES.includes(code)) return 'FIX-RISK-009';
  return APPLICATION_CODES.includes(code) ? 'FIX-RISK-002' : 'FIX-RISK-003';
}

describe('trust and risk errors (FIX-RISK-001 D11, FIX-RISK-003 D3, FIX-RISK-002 D18)', () => {
  test('every definition composes into one catalog; each keeps the owner of the requirement that defined it', () => {
    const catalog = createErrorCatalog(RISK_ERRORS);
    expect(RISK_ERRORS.map((definition) => definition.code)).toEqual([
      ...FOUNDATION_CODES,
      ...LIFECYCLE_CODES,
      ...APPLICATION_CODES,
      ...AUTHORING_CODES,
      ...ELIGIBILITY_CODES,
      ...STAFF_ROUTE_CODES,
      ...OVERRIDE_CODES,
      ...INCIDENT_CODES,
      ...COMPLAINT_CODES,
      ...CLAIM_CODES,
    ]);
    expect(Object.isFrozen(RISK_ERRORS)).toBe(true);
    for (const definition of RISK_ERRORS) {
      expect(catalog.get(definition.code)).toBe(definition);
      expect(definition.owner).toBe(ownerOf(definition.code));
      // FIX-RISK-005 D8: only a failed read of a route-input fact is worth retrying
      expect(definition.retryable).toBe(definition.code === 'RISK_INPUT_SOURCE_UNAVAILABLE');
    }
  });

  test('categories and statuses: an invalid scope is VALIDATION 400, a rejected write INTERNAL 500', () => {
    expect([POLICY_SCOPE_INVALID.category, POLICY_SCOPE_INVALID.status]).toEqual([
      'VALIDATION',
      400,
    ]);
    expect([RISK_WRITE_REJECTED.category, RISK_WRITE_REJECTED.status]).toEqual(['INTERNAL', 500]);
  });

  test('the codes FIX-RISK-001 handed to FIX-RISK-003 are now defined (H-3)', () => {
    const codes: readonly string[] = RISK_ERRORS.map((definition) => definition.code);
    for (const code of [
      'POLICY_SCOPE_CONFLICT',
      'POLICY_DEFINITION_NOT_FOUND',
      'POLICY_VERSION_NOT_FOUND',
      'POLICY_DECISION_NOT_FOUND',
      'RETENTION_HOLD_NOT_FOUND',
    ]) {
      expect(codes).toContain(code);
    }
  });

  test('RISK_WRITE_REJECTED serialises and logs as fixed text; its cause never reaches the body', () => {
    const cause = new Error('constraint retention_holds_reason_check: a hold reason');
    const error = new AppError(RISK_WRITE_REJECTED, { cause });
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'RISK_WRITE_REJECTED',
      message: RISK_WRITE_REJECTED.message,
      retryable: false,
    });
    expect(error.cause).toBe(cause);
    const described = describeError(error);
    expect(described.error).not.toHaveProperty('details');
    expect(described.error.message).toBe(RISK_WRITE_REJECTED.message);
  });

  test('POLICY_SCOPE_INVALID carries a reason code only; the messages name no value', () => {
    const error = new AppError(POLICY_SCOPE_INVALID, { details: { reason: 'missing-ancestor' } });
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'POLICY_SCOPE_INVALID',
      message: POLICY_SCOPE_INVALID.message,
      retryable: false,
      details: { reason: 'missing-ancestor' },
    });
    for (const definition of RISK_ERRORS) {
      expect(definition.message).not.toMatch(/[0-9a-f]{8}-|US-|reason:|context|v\d/i);
    }
  });

  test('POLICY_SCOPE_CONFLICT raised from a database refusal keeps the cause off the body and has no versions', () => {
    const cause = Object.assign(new Error('exclusion violation'), {
      constraint: 'policy_versions_exclusive_active',
    });
    const error = new AppError(POLICY_SCOPE_CONFLICT, {
      details: { rule: 'exclusive-scope' },
      cause,
    });
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'POLICY_SCOPE_CONFLICT',
      message: POLICY_SCOPE_CONFLICT.message,
      retryable: false,
      details: { rule: 'exclusive-scope' },
    });
    expect(error.cause).toBe(cause);
    expect(error.status).toBe(409);
  });

  test('transition and value refusals carry closed-set details only', () => {
    const transition = new AppError(POLICY_VERSION_TRANSITION_INVALID, {
      details: { from: 'RETIRED', operation: 'activate' },
    });
    expect(JSON.parse(JSON.stringify(transition))).toMatchObject({
      code: 'POLICY_VERSION_TRANSITION_INVALID',
      details: { from: 'RETIRED', operation: 'activate' },
    });
    const values = new AppError(POLICY_VERSION_VALUES_INVALID, {
      details: { reason: 'extra-parameter', extraCount: 1 },
    });
    expect(values.status).toBe(422);
    expect(JSON.stringify(values)).not.toMatch(/unknownParameter/);
  });

  test('the evaluation codes: an invalid context is VALIDATION 422 with a closed violation, an operation mismatch CONFLICT 409 with no details', () => {
    const invalid = new AppError(POLICY_CONTEXT_INVALID, {
      details: { violation: 'unknown-property' },
    });
    expect(JSON.parse(JSON.stringify(invalid))).toEqual({
      code: 'POLICY_CONTEXT_INVALID',
      message: POLICY_CONTEXT_INVALID.message,
      retryable: false,
      details: { violation: 'unknown-property' },
    });
    expect([invalid.category, invalid.status]).toEqual(['VALIDATION', 422]);
    const mismatch = new AppError(POLICY_DECISION_OPERATION_MISMATCH);
    expect(JSON.parse(JSON.stringify(mismatch))).toEqual({
      code: 'POLICY_DECISION_OPERATION_MISMATCH',
      message: POLICY_DECISION_OPERATION_MISMATCH.message,
      retryable: false,
    });
    expect([mismatch.category, mismatch.status]).toEqual(['CONFLICT', 409]);
  });
});
