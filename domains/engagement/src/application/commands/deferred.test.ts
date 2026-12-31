import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import {
  ENGAGEMENT_CONSUMERS_NOT_BUILT,
  ENGAGEMENT_JOBS_BUILT,
  ENGAGEMENT_JOBS_NOT_BUILT,
} from './deferred.js';

/**
 * FIX-ENG-004 D-14 and AC-5 (the FIX-SVC-004 D-11 pattern): every job of the manifest is either
 * built or recorded as not built with its reason; every event the specification's section 10 or the
 * requirement names is either consumed or recorded as handed on with its reason, so neither list can
 * drift from the manifest.
 */
const manifest = readFileSync(
  fileURLToPath(new URL('../../../manifest.yaml', import.meta.url)),
  'utf8',
);
const listOf = (key: string, indent: string): string[] =>
  (
    new RegExp(`^${indent}${key}:\\n((?:(?:${indent}  - .+|${indent}  #.*)\\n)+)`, 'm').exec(
      manifest,
    )?.[1] ?? ''
  )
    .split('\n')
    .filter((line) => line.trim().startsWith('- '))
    .map((line) => line.replace(/^\s*- /, '').trim());

describe('FIX-ENG-004 D-14, AC-5: what is built and what is handed on', () => {
  test("the jobs built and the jobs not built are exactly the manifest's, each not built with its reason", () => {
    const jobs = listOf('jobs', '  ');
    expect(jobs).toEqual([
      'SendNotification',
      'RetryDelivery',
      'ProcessProviderDeliveryWebhook',
      'RequestReview',
      'ConversationRetention',
      'ForwardMarketingOptOut',
    ]);
    expect([...ENGAGEMENT_JOBS_BUILT, ...Object.keys(ENGAGEMENT_JOBS_NOT_BUILT)].sort()).toEqual(
      [...jobs].sort(),
    );
    for (const reason of Object.values(ENGAGEMENT_JOBS_NOT_BUILT)) expect(reason).not.toBe('');
  });

  test('every event of section 10 and of the requirement is consumed or handed on with its reason, never both', () => {
    const consumed = Object.keys(CONSUMED_EVENT_TYPES);
    const notBuilt = Object.keys(ENGAGEMENT_CONSUMERS_NOT_BUILT);
    const named = [
      // specification section 10
      'DIAGNOSTIC_RESULT_READY',
      'TECHNICIAN_ASSIGNED',
      'APPOINTMENT_SCHEDULED',
      'SCOPE_CHANGE_REQUESTED',
      'WORK_COMPLETED',
      'PAYMENT_CAPTURED',
      'PAYOUT_FAILED',
      'CAMPAIGN_SEND_REQUESTED',
      // the requirement's primary flow, steps 2 and 3
      'PRIVACY_EXPORT_READY',
      'CONSENT_WITHDRAWN',
      'COMMUNICATION_PREFERENCE_CHANGED',
      'USER_DELETION_DUE',
      'SCOPE_CHANGE_APPROVED',
      'SCOPE_CHANGE_REJECTED',
      'CUSTOMER_SIGNED_OFF',
      // G-FUL-002-1, Q7a
      'REQUEST_CLOSED_BEFORE_WORK',
      // G-ID-009-4, part 2
      'HOMEOWNER_QUESTION_ASKED',
      // FIX-CON-013 Part 3
      'PAYEE_SETUP_REQUESTED',
    ];
    for (const event of named) {
      expect(consumed.includes(event) !== notBuilt.includes(event), event).toBe(true);
    }
    expect(consumed.filter((e) => notBuilt.includes(e))).toEqual([]);
    for (const reason of Object.values(ENGAGEMENT_CONSUMERS_NOT_BUILT)) expect(reason).not.toBe('');
  });

  test("the manifest's consumes is section 10 plus exactly the events consumed beyond it", () => {
    const consumes = listOf('consumes', '');
    expect(consumes.sort()).toEqual(
      [
        ...new Set([
          ...Object.keys(CONSUMED_EVENT_TYPES),
          'PAYMENT_CAPTURED',
          'PAYOUT_FAILED',
          'CAMPAIGN_SEND_REQUESTED',
        ]),
      ].sort(),
    );
  });
});
