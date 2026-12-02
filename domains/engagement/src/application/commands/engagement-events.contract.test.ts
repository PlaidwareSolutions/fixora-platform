import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  validateEvent,
} from '@fixora/platform-events';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import { ENGAGEMENT_EVENTS } from '../../contracts/events.js';
import type {
  DeliveryAttempt,
  Notification,
  Referral,
  Review,
  Suppression,
} from '../../domain/aggregates/model.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { NO_FEEDBACK_ANSWERS } from '../../domain/value-objects/vocabulary.js';
import {
  NOTIFICATION_OPERATIONS,
  REFERRAL_OPERATIONS,
  REVIEW_OPERATIONS,
} from '../../domain/state-machines/transitions.js';
import {
  attemptFailedEvent,
  finalFailureEvent,
  notificationCreatedEvent,
  notificationDeliveredEvent,
  notificationSentEvent,
  referralCreatedEvent,
  reviewRequestedEvent,
  reviewSubmittedEvent,
  suppressionCreatedEvent,
} from './engagement-events.js';
import { EVENT_OF_RECORD, NO_EVENT, createOutboxTransitionSink } from './outbox-sink.js';

/**
 * FIX-ENG-004 (plan section 3, D-1, D-2): the six events are registered with strict payloads of
 * identifiers, closed codes and instants, INTERNAL, naming no person; every builder output is a
 * valid envelope once the outbox wraps it; the table from transition records to events covers every
 * operation and creation, and refuses the undecided and the unknown.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const contracts = loadEventContracts({ repositoryRoot: root });
const id = (n: number) => `6d1e2f30-4a5b-4c6d-8e7f-${String(n).padStart(12, '0')}`;
const T = new Date('2026-11-25T10:00:00.000Z');
const T2 = new Date('2026-11-25T10:00:01.000Z');
const job = SYSTEM_ACTORS.entries.find((e) => e.key === 'engagement.send-notification');
if (job === undefined) throw new Error('the send job is not registered');
const context = { actor: { type: 'system' as const, id: job.actor_id } };
const NEEDLE = 'NEEDLE-person-or-wording';

const notification: Notification = {
  id: id(1),
  recipientUserId: id(99),
  notificationType: 'WORK_COMPLETED',
  channel: 'IN_APP',
  templateVersionId: id(2),
  relatedRecordType: 'WORK_ORDER',
  relatedRecordId: id(3),
  sourceEventId: id(4),
  state: 'SENT',
  stateChangedAt: T2,
  readAt: null,
  withheldAt: null,
  withheldReason: null,
  staleFlaggedAt: null,
  messageClass: 'TRANSACTIONAL',
  finalReason: null,
  version: 3,
  createdAt: T,
  updatedAt: T2,
};
const attempt = (outcomeCode: string | null): DeliveryAttempt => ({
  id: id(10),
  notificationId: id(1),
  attemptNumber: 1,
  attemptedAt: T,
  providerReference: NEEDLE,
  outcomeCode,
  outcomeRecordedAt: outcomeCode === null ? null : T2,
  createdAt: T,
});
const record = (
  operation: string,
  extra: { readonly [K in keyof TransitionRecord]?: TransitionRecord[K] | undefined } = {},
): TransitionRecord =>
  Object.fromEntries(
    Object.entries({
      aggregate: 'Notification',
      operation,
      aggregateId: id(1),
      versionRead: 2,
      from: 'X',
      to: 'Y',
      deliveryAttemptId: id(10),
      ...extra,
    }).filter(([, value]) => value !== undefined),
  ) as unknown as TransitionRecord;
const suppression: Suppression = {
  id: id(20),
  userId: id(99),
  channel: 'EMAIL',
  reasonCode: 'NEEDLE_REASON',
  scope: 'ALL',
  effectiveAt: T,
  createdAt: T,
};
const review: Review = {
  id: id(30),
  workOrderId: id(3),
  requestedOfUserId: id(99),
  requestedAt: T,
  state: 'REQUESTED',
  stateChangedAt: T,
  submittedAt: null,
  answers: NO_FEEDBACK_ANSWERS,
  version: 1,
  createdAt: T,
  updatedAt: T,
};
// FIX-HO-014 P4-4: a submission with answers; none may travel in the event
const submitted: Review = {
  ...review,
  state: 'SUBMITTED',
  stateChangedAt: T2,
  submittedAt: T2,
  answers: {
    arrived_in_window: 'NO',
    work_explained: 'PARTLY',
    problem_fixed: 'TOO_EARLY_TO_TELL',
    area_left_clean: 'YES',
    would_book_again: 'MAYBE',
  },
  version: 2,
};

// FIX-ENG-008 D-8: a referral with its referrer and reference; neither may travel in the event
const referral: Referral = {
  id: id(40),
  referrerUserId: id(99),
  reference: 'NEEDLE-person-or-wording-00',
  state: 'CREATED',
  sharedAt: null,
  attributedAt: null,
  version: 1,
  createdAt: T,
  updatedAt: T,
};

const BUILT: readonly [string, OutboxEventInput][] = [
  ['NOTIFICATION_CREATED', notificationCreatedEvent(context, notification)],
  [
    'NOTIFICATION_SENT',
    notificationSentEvent(
      context,
      notification,
      record('dispatchNotification', { consentBasis: 'NOT_REQUIRED' }),
      [attempt(null)],
    ),
  ],
  [
    'NOTIFICATION_DELIVERED',
    notificationDeliveredEvent(context, notification, record('recordDelivered'), [
      attempt('DELIVERED'),
    ]),
  ],
  [
    'NOTIFICATION_FAILED (attempt)',
    attemptFailedEvent(context, notification, record('recordDeliveryFailed'), [
      attempt('FAILED_TRANSIENT'),
    ]),
  ],
  [
    'NOTIFICATION_FAILED (final)',
    finalFailureEvent(
      context,
      { ...notification, state: 'FAILED_FINAL' },
      record('failNotification', {
        deliveryAttemptId: undefined,
        finalReason: 'RETRY_BUDGET_EXHAUSTED',
        escalate: true,
      }),
      [attempt('FAILED_TRANSIENT')],
    ),
  ],
  ['SUPPRESSION_CREATED', suppressionCreatedEvent(context, suppression)],
  ['REVIEW_REQUESTED', reviewRequestedEvent(context, review)],
  ['REVIEW_SUBMITTED', reviewSubmittedEvent(context, submitted)],
  ['REFERRAL_CREATED', referralCreatedEvent(context, referral)],
];

const envelopeOf = (input: OutboxEventInput, payload: Record<string, unknown> = {}) => ({
  event_id: randomUUID(),
  event_type: input.event_type,
  event_version: input.event_version,
  aggregate_type: input.aggregate_type,
  aggregate_id: input.aggregate_id,
  occurred_at: input.occurred_at.toISOString(),
  recorded_at: new Date().toISOString(),
  actor_type: input.actor_type,
  actor_id: input.actor_id,
  market_id: input.market_id,
  correlation_id: randomUUID(),
  causation_id: input.causation_id,
  payload: { ...input.payload, ...payload },
  metadata: {
    producer: input.producer,
    schema: `${input.event_type}.v${String(input.event_version)}`,
  },
});

describe('FIX-ENG-004: the Engagement events (eight since FIX-ENG-008)', () => {
  test('the eight are registered at version 1 (two also at version 2, FIX-ENG-007), owned by Engagement, INTERNAL, with the outbox retention class; the other three stay pending', () => {
    const raw = JSON.parse(readFileSync(`${root}/contracts/events/registry.json`, 'utf8')) as {
      events: {
        constant: string;
        owner: string;
        status: string;
        pii_classification?: string;
        retention_class?: string;
        version: number;
      }[];
    };
    const own = raw.events.filter((e) => e.owner === 'engagement');
    expect(
      own
        .filter((e) => e.status === 'registered')
        .map((e) => e.constant)
        .sort(),
    ).toEqual(
      [
        ...ENGAGEMENT_EVENTS.map((e) => e.constant),
        // FIX-ENG-007 D-6: v1 stays registered beside v2 (the replay of older events)
        'NOTIFICATION_DELIVERED',
        'NOTIFICATION_FAILED',
      ].sort(),
    );
    expect(
      own
        .filter((e) => e.status === 'pending')
        .map((e) => e.constant)
        .sort(),
      // FIX-ENG-008 D-8: nothing qualifies until the owner names what does (OD-W9-09 option B)
    ).toEqual(['MESSAGE_DELIVERED', 'MESSAGE_SENT', 'REFERRAL_QUALIFIED']);
    for (const e of own.filter((x) => x.status === 'registered')) {
      const v2 = e.constant === 'NOTIFICATION_DELIVERED' || e.constant === 'NOTIFICATION_FAILED';
      expect(v2 ? [1, 2] : [1], e.constant).toContain(e.version);
      expect([e.version, e.pii_classification, e.retention_class], e.constant).toEqual([
        e.version,
        'INTERNAL',
        'delivered-outbox-event',
      ]);
    }
  });

  test.each(BUILT)('%s: the builder output is a valid envelope', (name, input) => {
    const result = validateEvent(contracts, envelopeOf(input));
    expect(result.ok, `${name} ${JSON.stringify(result.ok ? '' : result.issues)}`).toBe(true);
  });

  test.each(BUILT)('%s: a field removed, or an extra field, is refused', (name, input) => {
    for (const key of Object.keys(input.payload)) {
      const without = Object.fromEntries(Object.entries(input.payload).filter(([k]) => k !== key));
      expect(
        validateEvent(contracts, { ...envelopeOf(input), payload: without }).ok,
        `${name} - ${key}`,
      ).toBe(false);
    }
    expect(
      validateEvent(contracts, envelopeOf(input, { recipient_user_id: id(99) })).ok,
      name,
    ).toBe(false);
  });

  test('no payload names a person, wording, a provider reference, a reason text or an address', () => {
    const FORBIDDEN =
      /(^|_)(user|recipient|address|email|phone|subject|body|text|provider|reference|reason_code|name)(_|$)/;
    for (const [name, input] of BUILT) {
      expect(JSON.stringify(input.payload), name).not.toContain('NEEDLE');
      expect(JSON.stringify(input.payload), name).not.toContain(id(99));
      for (const [key, value] of Object.entries(input.payload)) {
        // FIX-ENG-007 D-6: the Growth campaign recipient record's id, not a person
        if (key !== 'campaign_recipient_id')
          expect(FORBIDDEN.test(key), `${name}.${key}`).toBe(false);
        const scalar =
          value === null ||
          typeof value === 'number' ||
          typeof value === 'boolean' ||
          (typeof value === 'string' &&
            /^([0-9a-f-]{36}|\d{4}-\d\d-\d\dT[\d:.]+Z|[A-Z][A-Z0-9_]*)$/.test(value));
        expect(scalar, `${name}.${key}`).toBe(true);
      }
    }
  });

  test('NOTIFICATION_FAILED: the schema holds the pairing of a final and an attempt failure (review note)', () => {
    const final = BUILT.find(([name]) => name === 'NOTIFICATION_FAILED (final)')?.[1];
    const attempt = BUILT.find(([name]) => name === 'NOTIFICATION_FAILED (attempt)')?.[1];
    if (final === undefined || attempt === undefined) throw new Error('no failure builders');
    for (const bad of [
      { escalate: false },
      { final_reason: null },
      { outcome_code: 'FAILED_TRANSIENT' },
    ]) {
      expect(validateEvent(contracts, envelopeOf(final, bad)).ok, JSON.stringify(bad)).toBe(false);
    }
    for (const bad of [
      { escalate: true },
      { final_reason: 'FAILURE_PERMANENT' },
      { outcome_code: null },
      { delivery_attempt_id: null },
    ]) {
      expect(validateEvent(contracts, envelopeOf(attempt, bad)).ok, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });

  test('NOTIFICATION_SENT carries the basis, and NOT_REQUIRED is never a consent (FIX-ENG-002 review m1)', () => {
    const sent = BUILT.find(([name]) => name === 'NOTIFICATION_SENT')?.[1];
    expect(sent?.payload).toMatchObject({ consent_basis: 'NOT_REQUIRED' });
    expect(JSON.stringify(sent?.payload)).not.toMatch(/GRANTED|consent_granted/);
    expect(() =>
      notificationSentEvent(context, notification, record('dispatchNotification'), [attempt(null)]),
    ).toThrow(/consent basis/);
  });

  test('a builder refuses a row that does not show its fact', () => {
    // section 17: only an exact DELIVERED is ever announced delivered
    for (const code of [null, 'UNKNOWN', 'FAILED_TRANSIENT']) {
      expect(() =>
        notificationDeliveredEvent(context, notification, record('recordDelivered'), [
          attempt(code),
        ]),
      ).toThrow(TypeError);
    }
    expect(() =>
      attemptFailedEvent(context, notification, record('recordDeliveryFailed'), [
        attempt('UNKNOWN'),
      ]),
    ).toThrow(TypeError);
    // every final failure carries its reason and is escalated (invariant 6)
    expect(() =>
      finalFailureEvent(
        context,
        notification,
        record('failNotification', { deliveryAttemptId: undefined }),
        [],
      ),
    ).toThrow(TypeError);
    expect(() =>
      notificationSentEvent(
        context,
        notification,
        record('dispatchNotification', { consentBasis: 'NOT_REQUIRED', deliveryAttemptId: id(11) }),
        [attempt(null)],
      ),
    ).toThrow(TypeError);
  });

  test('REVIEW_SUBMITTED carries no answer, and refuses a review not recorded SUBMITTED (FIX-HO-014 P4-4)', () => {
    const built = BUILT.find(([name]) => name === 'REVIEW_SUBMITTED')?.[1];
    if (built === undefined) throw new Error('no REVIEW_SUBMITTED builder');
    expect(built.payload).toEqual({
      review_id: submitted.id,
      work_order_id: submitted.workOrderId,
      submitted_at: T2.toISOString(),
    });
    expect(JSON.stringify(built)).not.toMatch(/PARTLY|MAYBE|TOO_EARLY|answer/);
    expect(validateEvent(contracts, envelopeOf(built, { problem_fixed: 'YES' })).ok).toBe(false);
    expect(() => reviewSubmittedEvent(context, review)).toThrow(TypeError);
  });

  test('the record table covers every notification, review and referral operation and the four creations; NO_EVENT is exactly the plan section 3, and nothing is undecided', () => {
    expect(Object.keys(EVENT_OF_RECORD).sort()).toEqual(
      [
        ...NOTIFICATION_OPERATIONS.map((op) => `Notification:${op}`),
        ...REVIEW_OPERATIONS.map((op) => `Review:${op}`),
        ...REFERRAL_OPERATIONS.map((op) => `Referral:${op}`),
        'Referral:createReferral',
        'Notification:createNotification',
        'Suppression:createSuppression',
        'Review:requestReview',
      ].sort(),
    );
    expect(
      Object.entries(EVENT_OF_RECORD)
        .filter(([, e]) => e === NO_EVENT)
        .map(([k]) => k)
        .sort(),
    ).toEqual([
      'Notification:queueNotification',
      'Notification:scheduleRetry',
      // FIX-ENG-008 D-8: a share and an attribution publish nothing
      'Referral:attributeReferral',
      'Referral:markReferralShared',
    ]);
    expect(EVENT_OF_RECORD['Review:submitReview']).toBe('REVIEW_SUBMITTED');
    // every registered event is announced by at least one record
    for (const event of ENGAGEMENT_EVENTS) {
      expect(Object.values(EVENT_OF_RECORD), event.constant).toContain(event.constant);
    }
  });

  test('the sink refuses an unknown record and an outbox without append', async () => {
    const appended: unknown[] = [];
    const sink = createOutboxTransitionSink({
      outbox: {
        append: (_tx: unknown, e: unknown) => Promise.resolve(void appended.push(e)),
      } as never,
      readers: {} as never,
      audit: () => Promise.resolve(),
    });
    const tx = {} as never;
    const ctx = { operation: 'X', actor: context.actor };
    await expect(sink.record(tx, [record('teleport')], ctx)).rejects.toThrow(
      /no entry in the event table/,
    );
    await sink.record(tx, [record('queueNotification')], ctx);
    expect(appended).toEqual([]);
    expect(() =>
      createOutboxTransitionSink({
        outbox: {} as never,
        readers: {} as never,
        audit: () => Promise.resolve(),
      }),
    ).toThrow(/append/);
  });
});
