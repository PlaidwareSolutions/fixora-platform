import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { SYSTEM_ACTORS } from '@fixora/platform-events';
import { describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { CASE_KINDS } from '../../domain/value-objects/catalogue.js';
import { CASE_SIGNALS } from './case-signals.js';

/**
 * FIX-OPS-004 Part A1, plan D-2 to D-4, D-10, D-13: the signals that open or link a case, their
 * kinds and subjects, and the ones deliberately not consumed.
 */
const ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000400101';
const OTHER = '5e7d1c2b-3a4f-4b6c-9d8e-000000400201';
const byConsumer = (name: string) => {
  const found = CASE_SIGNALS.find((s) => s.consumer === name);
  if (found === undefined) throw new Error(name);
  return found;
};

describe('FIX-OPS-004 D-2: the case signals', () => {
  test('exactly the thirteen signals (five of Part A1, three of Part B, FIX-GROW-006, G-OPS-004-8, G-OPS-004-9, G-FUL-002-1), each to its kind', () => {
    expect(CASE_SIGNALS.map((s) => [s.eventType, s.caseKind, s.consumer])).toEqual([
      [
        CONSUMED_EVENT_TYPES.MANUAL_DISPATCH_REQUIRED,
        'DISPATCH',
        'operations.manual-dispatch-required',
      ],
      [CONSUMED_EVENT_TYPES.CREDENTIAL_REJECTED, 'CREDENTIAL', 'operations.credential-rejected'],
      [CONSUMED_EVENT_TYPES.CREDENTIAL_EXPIRED, 'CREDENTIAL', 'operations.credential-expired'],
      [
        CONSUMED_EVENT_TYPES.NOTIFICATION_FAILED,
        'NOTIFICATION_FAILURE',
        'operations.notification-failed',
      ],
      [CONSUMED_EVENT_TYPES.SAFETY_ESCALATED, 'SAFETY', 'operations.safety-escalated'],
      // Part B (D-21)
      [CONSUMED_EVENT_TYPES.PAYMENT_CAPTURE_FAILED, 'PAYMENT', 'operations.payment-capture-failed'],
      [CONSUMED_EVENT_TYPES.PAYOUT_FAILED, 'PAYMENT', 'operations.payout-failed'],
      [CONSUMED_EVENT_TYPES.CLAIM_OPENED, 'COMPLAINT_CLAIM', 'operations.claim-opened'],
      // FIX-GROW-006 (plan D-4): Growth's failed campaign run
      [CONSUMED_EVENT_TYPES.CAMPAIGN_RUN_FAILED, 'CAMPAIGN', 'operations.campaign-run-failed'],
      // G-OPS-004-8 (plan D-1): Trust & Risk's complaint
      [CONSUMED_EVENT_TYPES.COMPLAINT_OPENED, 'COMPLAINT_CLAIM', 'operations.complaint-opened'],
      // G-OPS-004-9 (plan D-1): Trust & Risk's incident
      [CONSUMED_EVENT_TYPES.INCIDENT_OPENED, 'SAFETY', 'operations.incident-opened'],
      // G-FUL-002-1 step 3: Service Execution's work that stopped unfinished
      [
        CONSUMED_EVENT_TYPES.WORK_STOPPED_UNFINISHED,
        'SERVICE_RECOVERY',
        'operations.work-stopped-unfinished',
      ],
      [
        CONSUMED_EVENT_TYPES.WORK_COMPLETED_IN_ENDED_VISIT,
        'SERVICE_RECOVERY',
        'operations.work-completed-in-ended-visit',
      ],
    ]);
    // FIX-ENG-007 D-6: NOTIFICATION_FAILED is read at v1 and v2; the others at v1
    for (const s of CASE_SIGNALS) {
      expect(s.versions, s.consumer).toEqual(
        s.consumer === 'operations.notification-failed' ? [1, 2] : [1],
      );
    }
  });

  test('D-3, D-4: HUMAN_REVIEW_REQUESTED and TECHNICIAN_SUSPENDED open no case', () => {
    const types = CASE_SIGNALS.map((s) => s.eventType);
    expect(types).not.toContain('fixora.diagnosis_ai.human_review_requested');
    expect(types).not.toContain('fixora.marketplace_supply.technician_suspended');
  });

  test('G-OPS-004-9 D-2: the incident (never its work order); one without its id is refused', () => {
    const opened = byConsumer('operations.incident-opened');
    expect(
      opened.subjectOf({
        incident_id: ID.toUpperCase(),
        work_order_id: OTHER,
        service_request_id: OTHER,
        reason_code: 'TEST_INCIDENT_REASON',
      }),
    ).toEqual({ subjectType: 'INCIDENT', subjectId: ID });
    expect(() => opened.subjectOf({ work_order_id: OTHER })).toThrow(TypeError);
    expect(() => opened.subjectOf({ incident_id: 'x', work_order_id: OTHER })).toThrow(TypeError);
  });

  test('D-10, D-23: every consumer is a registered Operations consumer actor (34 for Part A1, 43 for Part B, FIX-GROW-006 its own)', () => {
    const partB = new Set([
      'operations.payment-capture-failed',
      'operations.payout-failed',
      'operations.claim-opened',
    ]);
    for (const s of CASE_SIGNALS) {
      const entry = SYSTEM_ACTORS.entries.find((e) => e.key === s.consumer);
      expect(entry, s.consumer).toMatchObject({
        kind: 'consumer',
        owner: 'operations',
      });
      if (
        s.consumer === 'operations.campaign-run-failed' ||
        s.consumer === 'operations.complaint-opened' ||
        s.consumer === 'operations.incident-opened' ||
        s.consumer === 'operations.work-stopped-unfinished' ||
        s.consumer === 'operations.work-completed-in-ended-visit'
      ) {
        // FIX-GROW-006 D-6, G-OPS-004-8 D-4, G-OPS-004-9 D-5: after Part B (the number is the registry's at merge)
        expect(entry?.since).toBeGreaterThan(43);
      } else {
        expect(entry?.since).toBe(partB.has(s.consumer) ? 43 : 34);
      }
    }
  });

  test('every subject a signal names is one the kind allows (invariant 1)', () => {
    const samples: Record<string, unknown> = {
      'operations.manual-dispatch-required': { service_request_id: ID },
      'operations.credential-rejected': { technician_id: ID, contractor_id: OTHER },
      'operations.credential-expired': { technician_id: null, contractor_id: OTHER },
      'operations.notification-failed': { notification_id: ID, escalate: true },
      'operations.safety-escalated': { diagnostic_case_id: ID },
      'operations.payment-capture-failed': { payment_id: ID, work_order_id: OTHER },
      'operations.payout-failed': { payout_id: ID, payment_id: OTHER },
      'operations.claim-opened': { claim_id: ID, work_order_id: OTHER },
      'operations.campaign-run-failed': { campaign_id: OTHER, campaign_run_id: ID },
      'operations.complaint-opened': { complaint_id: ID, work_order_id: OTHER },
      'operations.incident-opened': { incident_id: ID, work_order_id: OTHER },
      'operations.work-stopped-unfinished': { work_order_id: ID, service_request_id: OTHER },
      'operations.work-completed-in-ended-visit': { work_order_id: ID, service_request_id: OTHER },
    };
    for (const s of CASE_SIGNALS) {
      const subject = s.subjectOf(samples[s.consumer]);
      const kind = CASE_KINDS.find((k) => k.kind === s.caseKind);
      expect(kind?.subjectTypes, s.consumer).toContain(subject?.subjectType);
    }
  });

  test('subjects: the request, the technician or else the contractor, the notice, the diagnostic case', () => {
    expect(
      byConsumer('operations.manual-dispatch-required').subjectOf({ service_request_id: ID }),
    ).toEqual({ subjectType: 'SERVICE_REQUEST', subjectId: ID });
    const rejected = byConsumer('operations.credential-rejected');
    expect(rejected.subjectOf({ technician_id: ID, contractor_id: OTHER })).toEqual({
      subjectType: 'TECHNICIAN',
      subjectId: ID,
    });
    expect(rejected.subjectOf({ technician_id: null, contractor_id: OTHER })).toEqual({
      subjectType: 'CONTRACTOR',
      subjectId: OTHER,
    });
    expect(
      byConsumer('operations.safety-escalated').subjectOf({
        diagnostic_case_id: ID.toUpperCase(),
      }),
    ).toEqual({ subjectType: 'DIAGNOSTIC_CASE', subjectId: ID });
  });

  test('Part B (D-21): the payment, the payout (never its payment), the claim (never its work order)', () => {
    expect(
      byConsumer('operations.payment-capture-failed').subjectOf({
        payment_id: ID.toUpperCase(),
        work_order_id: OTHER,
        reconciliation_item_id: OTHER,
      }),
    ).toEqual({ subjectType: 'PAYMENT', subjectId: ID });
    expect(
      byConsumer('operations.payout-failed').subjectOf({ payout_id: ID, payment_id: OTHER }),
    ).toEqual({ subjectType: 'PAYOUT', subjectId: ID });
    expect(
      byConsumer('operations.claim-opened').subjectOf({
        claim_id: ID,
        work_order_id: OTHER,
        incident_id: null,
      }),
    ).toEqual({ subjectType: 'CLAIM', subjectId: ID });
    // every one needs a person: no Part B signal is skipped
    expect(() => byConsumer('operations.payout-failed').subjectOf({ payment_id: OTHER })).toThrow(
      TypeError,
    );
  });

  test('G-OPS-004-8 D-1: the complaint (never its work order); one without its id is refused', () => {
    const opened = byConsumer('operations.complaint-opened');
    expect(
      opened.subjectOf({
        complaint_id: ID.toUpperCase(),
        work_order_id: OTHER,
        service_request_id: OTHER,
        subject_kind: 'TECHNICIAN',
      }),
    ).toEqual({ subjectType: 'COMPLAINT', subjectId: ID });
    expect(() => opened.subjectOf({ work_order_id: OTHER })).toThrow(TypeError);
  });

  test('NOTIFICATION_FAILED: only an escalated (final) failure needs a person', () => {
    const failed = byConsumer('operations.notification-failed');
    expect(failed.subjectOf({ notification_id: ID, escalate: true })).toEqual({
      subjectType: 'NOTIFICATION',
      subjectId: ID,
    });
    expect(failed.subjectOf({ notification_id: ID, escalate: false })).toBeUndefined();
    expect(() => failed.subjectOf({ notification_id: ID })).toThrow(TypeError);
  });

  test('a payload without its id is a TypeError (a programming fault; the router validated it)', () => {
    expect(() =>
      byConsumer('operations.manual-dispatch-required').subjectOf({ service_request_id: 'x' }),
    ).toThrow(TypeError);
    expect(() => byConsumer('operations.safety-escalated').subjectOf(null)).toThrow(TypeError);
  });

  test('the manifest lists every consumed signal', () => {
    const manifest = readFileSync(
      fileURLToPath(new URL('../../../manifest.yaml', import.meta.url)),
      'utf8',
    );
    for (const constant of [
      'MANUAL_DISPATCH_REQUIRED',
      'CREDENTIAL_REJECTED',
      'CREDENTIAL_EXPIRED',
      'NOTIFICATION_FAILED',
      'SAFETY_ESCALATED',
      'PAYMENT_CAPTURE_FAILED',
      'PAYOUT_FAILED',
      'CLAIM_OPENED',
      'COMPLAINT_OPENED',
      'INCIDENT_OPENED',
    ]) {
      expect(manifest).toMatch(new RegExp(`^  - ${constant}$`, 'm'));
    }
  });
});
