import { describe, expect, test } from 'vitest';

import {
  ENGAGEMENT_APPLICATION_ERRORS,
  ENGAGEMENT_PERMISSIONS,
  NO_QUIET_HOURS_CONFIGURATION,
  NOTIFICATION_CATALOGUE,
  PENDING_TRANSITION_SINK,
} from '../../contracts/application.js';
import {
  toDeliveryStatusDto,
  toInboxNotificationDto,
  toNotificationDto,
  toReviewDto,
  toSuppressionDto,
} from '../../domain/aggregates/dto.js';
import { ENGAGEMENT_ERRORS } from '../../domain/errors/engagement-errors.js';
import { ENGAGEMENT_RULE_ERRORS } from '../../domain/errors/engagement-rule-errors.js';
import {
  RECIPIENT,
  T0,
  attempts,
  notification,
  review,
  suppression,
} from '../../domain/state-machines/fixtures.test-support.js';
import { catalogueEntry, catalogueTemplate } from '../../domain/value-objects/catalogue.js';
import { readContactFacts } from './delivery-facts.js';

/** FIX-ENG-002 unit rules: the catalogue, the fact mapping, the DTO allowlists, errors and keys. */

describe('the catalogue (D-3; OD-W7-18 option A)', () => {
  test('eight homeowner in-app notices and one for the administrators of a company, each with its topic, template key and one related record type', () => {
    expect(
      NOTIFICATION_CATALOGUE.map((e) => [e.notificationType, e.topic, e.relatedRecordType]),
    ).toEqual([
      ['DIAGNOSTIC_RESULT_READY', 'service_updates', 'DIAGNOSTIC_CASE'],
      ['TECHNICIAN_ASSIGNED', 'service_updates', 'SERVICE_REQUEST'],
      ['APPOINTMENT_SCHEDULED', 'service_updates', 'APPOINTMENT'],
      ['SCOPE_CHANGE_REQUESTED', 'service_updates', 'WORK_ORDER'],
      ['WORK_COMPLETED', 'service_updates', 'WORK_ORDER'],
      ['REQUEST_CLOSED_BEFORE_WORK', 'service_updates', 'SERVICE_REQUEST'],
      ['HOMEOWNER_QUESTION_ASKED', 'service_updates', 'SERVICE_REQUEST'],
      ['PRIVACY_EXPORT_READY', 'account_notices', 'PRIVACY_EXPORT'],
      ['PAYEE_SETUP_REQUESTED', 'account_notices', 'ORGANIZATION'],
    ]);
    for (const entry of NOTIFICATION_CATALOGUE) {
      expect(entry.channels, entry.notificationType).toEqual(['IN_APP']);
      expect(entry.templateKey).toBe(entry.notificationType);
    }
  });

  test('no marketing notice and no email notice exist (outline section 6; OD-W7-03)', () => {
    for (const entry of NOTIFICATION_CATALOGUE) {
      expect(entry.topic).not.toBe('marketing');
      expect(entry.channels).not.toContain('EMAIL');
    }
    expect(catalogueEntry('MARKETING_OFFER')).toBeUndefined();
    expect(catalogueTemplate('WORK_COMPLETED', 'EMAIL')).toBeUndefined();
    expect(catalogueTemplate('WORK_COMPLETED', 'IN_APP')?.notificationType).toBe('WORK_COMPLETED');
  });
});

describe('the fact builder (D-5): known answers map, everything else is unknown, every failure is unavailable', () => {
  const n = notification('QUEUED');
  const port = (answer: unknown) => ({
    contactFacts: () =>
      answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer as never),
  });

  test.each([
    [{ consent: 'GRANTED', preference: 'ENABLED' }, true, 'RECORDED_CONSENT', true],
    [{ consent: 'NOT_REQUIRED', preference: 'ENABLED' }, true, 'NOT_REQUIRED', true],
    [{ consent: 'NOT_GRANTED', preference: 'DISABLED' }, false, null, false],
    [{ consent: 'UNDECIDED', preference: 'NOT_SET' }, null, null, null],
    [{ consent: 'granted', preference: 'enabled' }, null, null, null],
    [{ consent: 'toString', preference: '__proto__' }, null, null, null],
    [null, null, null, null],
    ['GRANTED', null, null, null],
  ])('%j -> granted %s, basis %s, enabled %s', async (answer, granted, basis, enabled) => {
    const facts = await readContactFacts(port(answer), n, 'service_updates');
    expect(facts.consent).toEqual({
      source: 'CUSTOMER_IDENTITY',
      userId: RECIPIENT,
      channel: 'IN_APP',
      granted,
      basis,
    });
    expect(facts.preference).toEqual({
      source: 'CUSTOMER_IDENTITY',
      userId: RECIPIENT,
      channel: 'IN_APP',
      topic: 'service_updates',
      enabled,
    });
  });

  test('a rejection, a timeout and no port are ENGAGEMENT_PORT_UNAVAILABLE, retryable', async () => {
    for (const p of [port(new Error('boom')), port(new Error('timeout exceeded')), undefined]) {
      await expect(readContactFacts(p, n, 'service_updates')).rejects.toMatchObject({
        code: 'ENGAGEMENT_PORT_UNAVAILABLE',
        retryable: true,
      });
    }
  });

  test('the quiet-hours default is no configuration (OD-W7-10)', async () => {
    expect(await NO_QUIET_HOURS_CONFIGURATION.current('EMAIL')).toBeNull();
    expect(await NO_QUIET_HOURS_CONFIGURATION.current('IN_APP')).toBeNull();
  });
});

describe('the DTOs carry no recipient, provider reference, source event or address', () => {
  const FORBIDDEN = /recipient|user_id|provider|source_event|address|email|phone/i;
  const keysOf = (value: unknown): string[] =>
    typeof value === 'object' && value !== null
      ? Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)])
      : [];

  test('every DTO key is allowlisted', () => {
    const n = notification('DELIVERED', {
      relatedRecordType: 'WORK_ORDER',
      relatedRecordId: '90000000-0000-4000-8000-000000000010',
      sourceEventId: '90000000-0000-4000-8000-000000000011',
    });
    const dtos = [
      toNotificationDto(n),
      toInboxNotificationDto({ notification: n, subjectText: null, bodyText: 'x' }),
      toDeliveryStatusDto(
        n,
        attempts('DELIVERED').map((a) => ({ ...a, providerReference: 'PROVIDER-REF' })),
        { operation: null, awaiting: 'NOT_APPLICABLE' },
      ),
      toSuppressionDto(suppression()),
      toReviewDto(review()),
    ];
    for (const dto of dtos) {
      for (const key of keysOf(dto)) expect(key).not.toMatch(FORBIDDEN);
      expect(JSON.stringify(dto)).not.toContain(RECIPIENT);
      expect(JSON.stringify(dto)).not.toContain('PROVIDER-REF');
    }
    expect(
      Object.keys(
        toInboxNotificationDto({ notification: n, subjectText: null, bodyText: 'x' }),
      ).sort(),
    ).toEqual([
      'body',
      'created_at',
      'delivered_at',
      'id',
      'message_class', // FIX-ENG-007 D-16: a class, never a person
      'notification_type',
      'read_at',
      'related_record',
      'subject',
      'topic',
      'version',
    ]);
    expect(toDeliveryStatusDto(n, [], { operation: null, awaiting: 'AWAIT_ANSWER' }).awaiting).toBe(
      'AWAIT_ANSWER',
    );
    expect(toNotificationDto(n).created_at).toBe(T0.toISOString());
  });
});

describe('errors, permissions and the sink (plan sections 5 and 6, D-14)', () => {
  test('eleven application errors, owned by FIX-ENG-002, FIX-ENG-006, FIX-ENG-007, FIX-ENG-008 and FIX-VS-010, unique across the three lists', () => {
    const all = [...ENGAGEMENT_ERRORS, ...ENGAGEMENT_RULE_ERRORS, ...ENGAGEMENT_APPLICATION_ERRORS];
    expect(new Set(all.map((e) => e.code)).size).toBe(all.length);
    expect(ENGAGEMENT_APPLICATION_ERRORS.map((e) => [e.code, e.status, e.retryable])).toEqual([
      ['ENGAGEMENT_REQUEST_INVALID', 400, false],
      ['ENGAGEMENT_IDEMPOTENCY_MISMATCH', 409, false],
      ['ENGAGEMENT_PORT_UNAVAILABLE', 503, true],
      ['ENGAGEMENT_ACTOR_NOT_PERMITTED', 403, false],
      ['ENGAGEMENT_TEMPLATE_NOT_CONFIGURED', 422, false],
      // FIX-ENG-006 plan D-8: an unmatched delivery fact is redelivered by the provider
      ['ENGAGEMENT_DELIVERY_FACT_UNMATCHED', 409, true],
      // FIX-ENG-007 plan D-10: every refused unsubscribe link, with one answer
      ['ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID', 400, false],
      // FIX-ENG-008 plan D-5: the caller has no referral yet (their own record only)
      ['ENGAGEMENT_REFERRAL_NOT_FOUND', 404, false],
      // FIX-VS-010 plan section 12: the delivery drill; only "not there yet" may be asked again
      ['ENGAGEMENT_DELIVERY_DRILL_OFF', 404, false],
      ['ENGAGEMENT_DELIVERY_DRILL_NOT_READY', 409, true],
      ['ENGAGEMENT_DELIVERY_DRILL_REFUSED', 422, false],
    ]);
    for (const e of ENGAGEMENT_APPLICATION_ERRORS) {
      expect(e.owner).toBe(
        e.code === 'ENGAGEMENT_DELIVERY_FACT_UNMATCHED'
          ? 'FIX-ENG-006'
          : e.code === 'ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID'
            ? 'FIX-ENG-007'
            : e.code === 'ENGAGEMENT_REFERRAL_NOT_FOUND'
              ? 'FIX-ENG-008'
              : e.code.startsWith('ENGAGEMENT_DELIVERY_DRILL_')
                ? 'FIX-VS-010'
                : 'FIX-ENG-002',
      );
      expect(e.message).not.toMatch(/\{|\$/);
    }
  });

  test('ten permission keys (the two review keys: FIX-HO-014 Part 4; the two referral keys: FIX-ENG-008; the drill: FIX-VS-010), none resource-typed, owned by engagement', () => {
    expect(ENGAGEMENT_PERMISSIONS.map((p) => p.permission.key)).toEqual([
      'notification.read',
      'notification.mark-read',
      'message-template.version.create',
      'suppression.create',
      'notification.delivery-status.read',
      'review.read',
      'review.submit',
      'referral.create',
      'referral.read',
      'notification.delivery-drill',
    ]);
    for (const p of ENGAGEMENT_PERMISSIONS) {
      expect(p.resourceType).toBeNull();
      expect(p.permission.owner).toBe('engagement');
    }
  });

  test('the default sink is the pending one until FIX-ENG-004', () => {
    expect(PENDING_TRANSITION_SINK.kind).toBe('PENDING');
  });
});
