import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

// loaded here, not inside a test: the first load of the whole application takes seconds on a busy
// machine, and inside a test it counts against that test's time limit
import * as application from './application.js';
import * as events from './events.js';
import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-OPS-001 public contract surface (AC-4)', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual(['MANUAL_ACTION_STATES', 'OPS_CASE_STATES']);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the source exports no note text, address, contact or amount', () => {
    expect(strip('./public.ts')).not.toMatch(/Note|BodyText|Address|Email|Phone|Amount|Money/);
  });

  test('no DTO is published on the public facade (FIX-OPS-002 publishes them on the application entry)', () => {
    expect(strip('./public.ts')).not.toMatch(/Dto\b|dto\.js/);
  });

  test('the events entry exports the consumed event types and (FIX-OPS-004 D-8, D-26) the five case events and the three manual-action events', () => {
    expect(Object.keys(events).sort()).toEqual([
      'CONSUMED_EVENT_TYPES',
      'MANUAL_ACTION_EXECUTED',
      'MANUAL_ACTION_FAILED',
      'MANUAL_ACTION_PROPOSED',
      'OPERATIONS_PUBLISHED_EVENTS',
      'OPS_CASE_ASSIGNED',
      'OPS_CASE_CLOSED',
      'OPS_CASE_CREATED',
      'OPS_CASE_ESCALATED',
      'OPS_CASE_RESOLVED',
    ]);
    // G-OPS-001-1 (reporting half) and the FIX-OPS-004 case intake (plan D-2, D-21)
    expect(events.CONSUMED_EVENT_TYPES).toEqual({
      ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
      MANUAL_DISPATCH_REQUIRED: 'fixora.marketplace_fulfillment.manual_dispatch_required',
      CREDENTIAL_REJECTED: 'fixora.marketplace_supply.credential_rejected',
      CREDENTIAL_EXPIRED: 'fixora.marketplace_supply.credential_expired',
      NOTIFICATION_FAILED: 'fixora.engagement.notification_failed',
      SAFETY_ESCALATED: 'fixora.diagnosis_ai.safety_escalated',
      // FIX-OPS-004 Part B (plan D-21)
      PAYMENT_CAPTURE_FAILED: 'fixora.commerce.payment_capture_failed',
      PAYOUT_FAILED: 'fixora.commerce.payout_failed',
      CLAIM_OPENED: 'fixora.trust_risk.claim_opened',
      // FIX-GROW-006 (plan D-4)
      CAMPAIGN_RUN_FAILED: 'fixora.growth.campaign_run_failed',
      // G-OPS-004-8 (plan D-1)
      COMPLAINT_OPENED: 'fixora.trust_risk.complaint_opened',
      // G-OPS-004-9 (plan D-1)
      INCIDENT_OPENED: 'fixora.trust_risk.incident_opened',
      // G-FUL-002-1 step 3
      WORK_STOPPED_UNFINISHED: 'fixora.service_execution.work_stopped_unfinished',
      WORK_COMPLETED_IN_ENDED_VISIT: 'fixora.service_execution.work_completed_in_ended_visit',
    });
  });

  test('the application entry exports the worker composition, the report names and (FIX-OPS-002) the API composition with its keys and errors, nothing else', () => {
    expect(Object.keys(application).sort()).toEqual([
      'ACCOUNT_ERASURE_HELD_ACTION',
      'ACCOUNT_ERASURE_HELD_REPORT',
      'CASE_KINDS',
      'CASE_SIGNALS',
      'ESCALATION_REASONS',
      'MANUAL_ACTION_KINDS',
      'MANUAL_ACTION_PORT_TIMEOUT_MS',
      'OPERATIONS_APPLICATION_ERRORS',
      'OPERATIONS_ERRORS',
      'OPERATIONS_HELD_REPORT_CONSUMER',
      'OPERATIONS_HELD_REPORT_INTENT_CLAIM',
      'OPERATIONS_PERMISSIONS',
      'OPERATIONS_RULE_ERRORS',
      'OPERATIONS_SLA_JOBS',
      'OPS_CASE_ASSIGN',
      'OPS_CASE_CLOSE',
      'OPS_CASE_CREATE',
      'OPS_CASE_ESCALATE',
      'OPS_CASE_NOTE_ADD',
      'OPS_CASE_READ',
      'OPS_CASE_RESOLVE',
      'OPS_MANUAL_ACTION_AUTHORIZE',
      'OPS_MANUAL_ACTION_EXECUTE',
      'OPS_MANUAL_ACTION_PROPOSE',
      'OPS_QUEUE_READ',
      'QUEUE_PAGE_DEFAULT',
      'QUEUE_PAGE_LIMIT',
      // FIX-OPSW-003: the search kinds and the text bound
      'SEARCH_HIT_KINDS',
      'SEARCH_TEXT_MAX',
      // FIX-OPS-004 Part A2: the timeline projection and its page bound
      'SUBJECT_FIELDS',
      'TIMELINE_PAGE_LIMIT',
      'TIMELINE_SOURCES',
      'composeOperationsApplication',
      'createOperationsCaseIntake',
      'createOperationsTimeline',
      'createOperationsWorker',
      'intakeCaseId',
      'timelineConsumerName',
    ]);
  });

  test('FIX-OPS-002 D-15: the DTOs are published through the application entry only, never the public facade', () => {
    expect(strip('./application.ts')).toMatch(/OpsCaseView/);
    expect(strip('./public.ts')).not.toMatch(/OpsCaseView|OpsNoteView|dto\.js/);
  });
});
