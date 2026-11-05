import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { describe, expect, test } from 'vitest';

import { USER, VERSION_ID } from '../value-objects/fixtures.test-support.js';
import {
  RISK_FINDING_KINDS,
  RISK_FINDING_STATUSES,
  RISK_QUEUE_STATUSES,
  RISK_SEVERITY_VALUES,
  SEVERITY_UNCLASSIFIED,
  isRiskFindingKind,
  isRiskFindingStatus,
  isRiskSeverity,
  newRiskFinding,
} from './risk-finding.js';

/*
 * FIX-RISK-006 unit tests: finding construction and validation (decisions D-1 to D-4). The severity
 * scale is a governed placeholder (OD-W2-04), so the tests hold that no value but `unclassified`
 * is accepted and that a classification is tied to the policy version that made it.
 */

const CASE_ID = '6A1B2C3D-4E5F-4A6B-8C9D-000000006009';
const EVENT_ID = '0f6a9a3e-6c2b-4f0e-9b1a-000000006009';
const ANALYSIS_ID = '4a1b2c3d-5e6f-4a7b-8c9d-000000006091';
const OPERATION = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
const CONSUMER = {
  type: 'system' as const,
  id: systemActorId('trust-risk.safety-escalated', SYSTEM_ACTORS),
};

const input = {
  subject: { type: 'diagnostic_case', id: CASE_ID },
  kind: 'SAFETY_ESCALATION',
  sourceEvent: { id: EVENT_ID, type: 'fixora.diagnosis_ai.safety_escalated' },
  causeId: ANALYSIS_ID,
  operationId: OPERATION,
  createdBy: CONSUMER,
};

describe('FIX-RISK-006 D-1 to D-4: finding construction', () => {
  test('the sets are closed: one kind, three statuses, a queue of the unfinished two, one severity', () => {
    expect(RISK_FINDING_KINDS).toEqual(['SAFETY_ESCALATION']);
    expect(RISK_FINDING_STATUSES).toEqual(['OPEN', 'ACKNOWLEDGED', 'CLOSED']);
    expect(RISK_QUEUE_STATUSES).toEqual(['OPEN', 'ACKNOWLEDGED']);
    expect(RISK_SEVERITY_VALUES).toEqual([SEVERITY_UNCLASSIFIED]);
    for (const kind of ['safety_escalation', 'FRAUD', ''])
      expect(isRiskFindingKind(kind)).toBe(false);
    for (const status of ['open', 'RESOLVED', '']) expect(isRiskFindingStatus(status)).toBe(false);
    for (const severity of ['low', 'high', 'critical', 'UNCLASSIFIED', '']) {
      expect(isRiskSeverity(severity)).toBe(false);
    }
  });

  test('a safety escalation finding is frozen, unclassified, and its ids are lower-cased', () => {
    const finding = newRiskFinding(input);
    expect(finding).toEqual({
      subject: { type: 'diagnostic_case', id: CASE_ID.toLowerCase() },
      kind: 'SAFETY_ESCALATION',
      severity: 'unclassified',
      policyVersionId: null,
      sourceEvent: { id: EVENT_ID, type: 'fixora.diagnosis_ai.safety_escalated' },
      causeId: ANALYSIS_ID,
      operationId: OPERATION,
      createdBy: CONSUMER,
    });
    expect(Object.isFrozen(finding)).toBe(true);
    // it holds nothing of the case beyond the references
    expect(Object.keys(finding).sort()).toEqual([
      'causeId',
      'createdBy',
      'kind',
      'operationId',
      'policyVersionId',
      'severity',
      'sourceEvent',
      'subject',
    ]);
  });

  test('a finding by a person needs no source event or cause', () => {
    const finding = newRiskFinding({
      subject: input.subject,
      kind: input.kind,
      operationId: OPERATION,
      createdBy: USER,
    });
    expect(finding).toMatchObject({ sourceEvent: null, causeId: null, createdBy: USER });
  });

  test('no severity but unclassified is accepted, with or without a policy version', () => {
    for (const severity of ['low', 'medium', 'high', 'critical', 'Unclassified']) {
      expect(() => newRiskFinding({ ...input, severity })).toThrow(
        /severity must be on the severity scale/,
      );
      expect(() => newRiskFinding({ ...input, severity, policyVersionId: VERSION_ID })).toThrow(
        /severity must be on the severity scale/,
      );
    }
  });

  test('an unclassified finding names no policy version (a classification is tied to its policy)', () => {
    expect(() => newRiskFinding({ ...input, policyVersionId: VERSION_ID })).toThrow(
      /names the policy version/,
    );
    expect(newRiskFinding({ ...input, policyVersionId: null }).policyVersionId).toBeNull();
  });

  test.each([
    ['an unknown kind', { kind: 'FRAUD_SIGNAL' }],
    ['a subject with an upper-case type', { subject: { type: 'DiagnosticCase', id: CASE_ID } }],
    ['a blank subject id', { subject: { type: 'diagnostic_case', id: '  ' } }],
    ['a non-uuid operation id', { operationId: 'not-a-uuid' }],
    ['a non-uuid cause', { causeId: 'analysis-1' }],
    ['a source event with a non-event type', { sourceEvent: { id: EVENT_ID, type: 'safety' } }],
    ['a source event with a non-uuid id', { sourceEvent: { id: 'x', type: 'fixora.a.b' } }],
    [
      'an anonymous actor',
      { createdBy: { type: 'anonymous', id: SYSTEM_ACTORS.entries[0]?.actor_id } },
    ],
    ['a system actor that is not registered', { createdBy: { type: 'system', id: VERSION_ID } }],
    ['a user id used as a system actor', { createdBy: { type: 'system', id: USER.id } }],
  ])('%s is refused with a TypeError that echoes no value', (_name, change) => {
    let thrown: unknown;
    try {
      newRiskFinding({ ...input, ...change });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(TypeError);
    const message = (thrown as TypeError).message;
    expect(message).toMatch(/^newRiskFinding: /);
    for (const value of [CASE_ID, EVENT_ID, ANALYSIS_ID, OPERATION, VERSION_ID, USER.id]) {
      expect(message).not.toContain(value);
    }
  });

  test('anything that is not an object is refused', () => {
    for (const bad of [null, undefined, 'finding', 3, []]) {
      expect(() => newRiskFinding(bad)).toThrow(TypeError);
    }
  });
});
