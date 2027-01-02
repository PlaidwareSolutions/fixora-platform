/**
 * The Trust & Risk error contract (FIX-RISK-003 D3 and D16; FIX-RISK-002 D18): the literal code,
 * category, HTTP status and retryability of every code the domain defines, FIX-RISK-001's and
 * FIX-RISK-002's included. A route of FIX-RISK-005
 * maps these codes, so a change here is a contract change and must be deliberate. Runs under
 * `pnpm test` and `pnpm test:contract`.
 */
import { describe, expect, test } from 'vitest';

import { RISK_ERRORS } from './risk-errors.js';

/** code, category, status, retryable, owner */
const CONTRACT: readonly (readonly [string, string, number, boolean, string])[] = [
  ['POLICY_SCOPE_INVALID', 'VALIDATION', 400, false, 'FIX-RISK-001'],
  ['RISK_WRITE_REJECTED', 'INTERNAL', 500, false, 'FIX-RISK-001'],
  ['POLICY_VERSION_TRANSITION_INVALID', 'CONFLICT', 409, false, 'FIX-RISK-003'],
  ['POLICY_VERSION_IMMUTABLE', 'CONFLICT', 409, false, 'FIX-RISK-003'],
  ['POLICY_VERSION_VALUES_INVALID', 'VALIDATION', 422, false, 'FIX-RISK-003'],
  ['POLICY_APPROVAL_SEPARATION_REQUIRED', 'CONFLICT', 409, false, 'FIX-RISK-003'],
  ['POLICY_EFFECTIVE_WINDOW_INVALID', 'VALIDATION', 422, false, 'FIX-RISK-003'],
  ['POLICY_SCOPE_CONFLICT', 'CONFLICT', 409, false, 'FIX-RISK-003'],
  ['RISK_TRANSITION_REASON_REQUIRED', 'VALIDATION', 400, false, 'FIX-RISK-003'],
  ['RISK_ACTOR_NOT_PERMITTED', 'AUTH', 403, false, 'FIX-RISK-003'],
  ['POLICY_NOT_DECLARED', 'NOT_FOUND', 404, false, 'FIX-RISK-003'],
  ['POLICY_DEFINITION_NOT_FOUND', 'NOT_FOUND', 404, false, 'FIX-RISK-003'],
  ['POLICY_VERSION_NOT_FOUND', 'NOT_FOUND', 404, false, 'FIX-RISK-003'],
  ['POLICY_DECISION_NOT_FOUND', 'NOT_FOUND', 404, false, 'FIX-RISK-003'],
  ['RETENTION_HOLD_NOT_FOUND', 'NOT_FOUND', 404, false, 'FIX-RISK-003'],
  ['RETENTION_HOLD_TRANSITION_INVALID', 'CONFLICT', 409, false, 'FIX-RISK-003'],
  ['POLICY_CONTEXT_INVALID', 'VALIDATION', 422, false, 'FIX-RISK-002'],
  ['POLICY_DECISION_OPERATION_MISMATCH', 'CONFLICT', 409, false, 'FIX-RISK-002'],
  ['RISK_REQUEST_INVALID', 'VALIDATION', 400, false, 'FIX-RISK-005'],
  ['RISK_INPUT_SOURCE_UNAVAILABLE', 'INTERNAL', 503, true, 'FIX-RISK-005'],
  ['RETENTION_HOLD_SUBJECT_UNKNOWN', 'VALIDATION', 422, false, 'FIX-RISK-005'],
  ['ELIGIBILITY_BLOCK_NOT_FOUND', 'NOT_FOUND', 404, false, 'FIX-RISK-010'],
  ['ELIGIBILITY_BLOCK_TRANSITION_INVALID', 'CONFLICT', 409, false, 'FIX-RISK-010'],
  ['ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN', 'VALIDATION', 422, false, 'FIX-RISK-014'],
  ['ELIGIBILITY_BLOCK_ALREADY_ACTIVE', 'CONFLICT', 409, false, 'FIX-RISK-014'],
  ['ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH', 'CONFLICT', 409, false, 'FIX-RISK-012'],
  ['OVERRIDE_CONTRACTOR_PERSON_REFUSED', 'POLICY', 403, false, 'FIX-RISK-012'],
  ['OVERRIDE_SCOPE_UNKNOWN', 'POLICY', 403, false, 'FIX-RISK-012'],
  ['OVERRIDE_REINSTATEMENT_STATE_INVALID', 'CONFLICT', 409, false, 'FIX-RISK-012'],
  ['OVERRIDE_NEW_ONBOARDING_REQUIRED', 'CONFLICT', 409, false, 'FIX-RISK-012'],
  ['OVERRIDE_ELIGIBILITY_CHECK_FAILED', 'POLICY', 422, false, 'FIX-RISK-012'],
  ['INCIDENT_REASONS_NOT_APPROVED', 'POLICY', 422, false, 'FIX-RISK-007'],
  ['INCIDENT_REASON_NOT_LISTED', 'VALIDATION', 422, false, 'FIX-RISK-007'],
  ['INCIDENT_OCCURRED_AT_INVALID', 'VALIDATION', 422, false, 'FIX-RISK-007'],
  ['INCIDENT_WORK_ORDER_UNKNOWN', 'VALIDATION', 422, false, 'FIX-RISK-007'],
  ['INCIDENT_NOT_FOUND', 'NOT_FOUND', 404, false, 'FIX-RISK-007'],
  ['COMPLAINT_CATEGORIES_NOT_APPROVED', 'POLICY', 422, false, 'FIX-RISK-008'],
  ['COMPLAINT_CATEGORY_NOT_LISTED', 'VALIDATION', 422, false, 'FIX-RISK-008'],
  ['COMPLAINT_WORK_ORDER_UNKNOWN', 'VALIDATION', 422, false, 'FIX-RISK-008'],
  ['COMPLAINT_NOT_FOUND', 'NOT_FOUND', 404, false, 'FIX-RISK-008'],
  ['COMPLAINT_TRANSITION_INVALID', 'CONFLICT', 409, false, 'FIX-RISK-008'],
  ['CLAIM_NOT_FOUND', 'NOT_FOUND', 404, false, 'FIX-RISK-009'],
  ['CLAIM_WORK_ORDER_UNKNOWN', 'VALIDATION', 422, false, 'FIX-RISK-009'],
  ['CLAIM_INCIDENT_UNKNOWN', 'VALIDATION', 422, false, 'FIX-RISK-009'],
  ['CLAIM_INCIDENT_MISMATCH', 'VALIDATION', 422, false, 'FIX-RISK-009'],
  ['CLAIM_EVIDENCE_REFERENCE_UNKNOWN', 'VALIDATION', 422, false, 'FIX-RISK-009'],
  ['CLAIM_EVIDENCE_ALREADY_RECORDED', 'CONFLICT', 409, false, 'FIX-RISK-009'],
  ['CLAIM_TRANSITION_INVALID', 'CONFLICT', 409, false, 'FIX-RISK-009'],
  ['CLAIM_DECISION_SEPARATION_REQUIRED', 'CONFLICT', 409, false, 'FIX-RISK-009'],
  ['CLAIM_OUTCOMES_NOT_APPROVED', 'POLICY', 422, false, 'FIX-RISK-009'],
  ['CLAIM_OUTCOME_NOT_LISTED', 'VALIDATION', 422, false, 'FIX-RISK-009'],
  ['POLICY_TEST_VALUES_NOT_PERMITTED', 'VALIDATION', 422, false, 'FIX-RISK-009'],
  // the withdrawal plan, Part B (founder round 25, OD-RISK-009-04)
  ['CLAIM_WITHDRAWAL_SEPARATION_REQUIRED', 'CONFLICT', 409, false, 'FIX-RISK-009'],
];

describe('the Trust & Risk error contract', () => {
  test('every code has exactly the category, status, retryability and owner of the contract table', () => {
    expect(
      RISK_ERRORS.map((definition) => [
        definition.code,
        definition.category,
        definition.status,
        definition.retryable,
        definition.owner,
      ]),
    ).toEqual(CONTRACT);
  });

  test('no message or details description invites a value, a reason text or a caller-supplied name', () => {
    for (const definition of RISK_ERRORS) {
      expect(definition.message).not.toMatch(/\{|\}|%s|\$\{/);
      // a description that names details says the input is never echoed, or names closed sets only
      const description = definition.description ?? '';
      expect(description).not.toMatch(/details\.(value|reason_text|subject|context|name)\b/);
    }
  });
});
