import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { useTestDatabase } from '../../infrastructure/repositories/engagement.test-support.js';
import {
  CONSUMER_NEEDS_PERSON_ACTION,
  NOTICE_CONSUMERS,
  PREFERENCE_CHANGED_CONSUMER,
} from './consumers.js';
import {
  type World,
  NOBODY_CAN_ANSWER,
  actorOf,
  consumerNamed,
  deliver,
  ensureCatalogueTemplates,
  envelope,
  inContext,
  newId,
  newWorld,
} from './engagement-app.test-support.js';

/**
 * FIX-ENG-004 AC-2 and decisions D-6, D-7 on real PostgreSQL: each notice consumer through
 * `consumeOnce` under its registered consumer actor creates and queues ONE notice for the record's
 * own person; a duplicate, a concurrent delivery and one whose marker is gone create no second; a
 * person who cannot read in-app notices gets none; an unknown record and a missing template are
 * recorded once for a person; a port that cannot answer is retried, never a pass. The projection
 * consumer applies only strictly newer changes.
 */

describe('FIX-ENG-004: the Engagement consumers', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  let w: World | undefined;
  const world = (): World => (w ??= newWorld(db));
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));
  const consumer = (name: string) => consumerNamed(world().worker.consumers, name);
  const noticesFor = (recipient: string) =>
    uow((tx) =>
      tx.query<{
        id: string;
        notification_type: string;
        state: string;
        related_record_type: string;
        related_record_id: string;
        source_event_id: string;
      }>(
        `SELECT id, notification_type, state, related_record_type, related_record_id, source_event_id
           FROM engagement.notifications WHERE recipient_user_id = $1`,
        [recipient],
      ),
    ).then((r) => r.rows);
  /** The handler alone, as a delivery whose platform marker is long gone would reach it. */
  const markerless = (c: ReturnType<typeof consumer>, event: Parameters<typeof deliver>[2]) =>
    uow((tx) => c.handle(tx, event));

  /** The seven events, each with the record ids the plan's table names and its owner scripted. */
  function scenario(type: keyof typeof NOTICE_CONSUMERS, recipient: string) {
    const record = newId();
    const request = newId();
    const owners = world().owners;
    switch (type) {
      case 'DIAGNOSTIC_RESULT_READY':
        owners.set(record, recipient);
        return {
          related: record,
          event: envelope(CONSUMED_EVENT_TYPES.DIAGNOSTIC_RESULT_READY, {
            diagnostic_case_id: record,
            case_version: 3,
            status: 'CUSTOMER_DECISION',
            recommendation_id: newId(),
            source_type: 'AI',
            analysis_id: null,
            review_id: null,
            finality: 'PRELIMINARY',
          }),
        };
      case 'TECHNICIAN_ASSIGNED':
        owners.set(record, recipient);
        return {
          related: record,
          event: envelope(CONSUMED_EVENT_TYPES.TECHNICIAN_ASSIGNED, {
            assignment_id: newId(),
            service_request_id: record,
            technician_id: newId(),
            job_offer_id: null,
            assignment_source: 'MANUAL_DISPATCH',
            assigned_at: '2026-11-25T12:00:00.000Z',
          }),
        };
      case 'APPOINTMENT_SCHEDULED':
        owners.set(request, recipient);
        return {
          related: record,
          event: envelope(CONSUMED_EVENT_TYPES.APPOINTMENT_SCHEDULED, {
            appointment_id: record,
            service_request_id: request,
            assignment_id: newId(),
            technician_id: newId(),
            window_starts_at: '2026-11-26T12:00:00.000Z',
            window_ends_at: '2026-11-26T14:00:00.000Z',
          }),
        };
      case 'SCOPE_CHANGE_REQUESTED':
        owners.set(record, request);
        owners.set(request, recipient);
        return {
          related: record,
          event: envelope(CONSUMED_EVENT_TYPES.SCOPE_CHANGE_REQUESTED, {
            scope_change_id: newId(),
            work_order_id: record,
            base_scope_version_id: newId(),
            proposed_scope_version_id: newId(),
            requested_by_technician_id: newId(),
            requested_at: '2026-11-25T12:00:00.000Z',
          }),
        };
      case 'WORK_COMPLETED':
        owners.set(request, recipient);
        return {
          related: record,
          event: envelope(CONSUMED_EVENT_TYPES.WORK_COMPLETED, {
            work_order_id: record,
            service_request_id: request,
            assignment_id: newId(),
            technician_id: newId(),
            technician_completion_id: newId(),
            policy_decision_id: null,
            evidence_ids: [],
            completed_at: '2026-11-25T12:00:00.000Z',
          }),
        };
      case 'REQUEST_CLOSED_BEFORE_WORK':
        owners.set(record, recipient);
        return {
          related: record,
          event: envelope(CONSUMED_EVENT_TYPES.REQUEST_CLOSED_BEFORE_WORK, {
            service_request_id: record,
            state: 'CANCELLED',
            reason_code: 'HOMEOWNER_NOT_REACHED',
            closed_at: '2026-12-28T12:00:00.000Z',
          }),
        };
      case 'HOMEOWNER_QUESTION_ASKED':
        owners.set(record, recipient);
        return {
          related: record,
          event: envelope(CONSUMED_EVENT_TYPES.HOMEOWNER_QUESTION_ASKED, {
            service_request_id: record,
            asked_at: '2026-12-30T12:00:00.000Z',
          }),
        };
      case 'PAYEE_SETUP_REQUESTED':
        world().administrators.set(record, [recipient]);
        return {
          related: record,
          event: envelope(CONSUMED_EVENT_TYPES.PAYEE_SETUP_REQUESTED, {
            payee_organization_id: record,
            requested_at: '2026-12-30T12:00:00.000Z',
          }),
        };
      case 'PRIVACY_EXPORT_READY':
        return {
          related: record,
          event: envelope(CONSUMED_EVENT_TYPES.PRIVACY_EXPORT_READY, {
            export_id: record,
            user_id: recipient,
            ready_at: '2026-11-25T12:00:00.000Z',
          }),
        };
      default:
        throw new Error(type);
    }
  }

  test('a missing template is a decided refusal: acknowledged and recorded once for a person, never looped on (runs first: no template exists yet)', async () => {
    const recipient = newId();
    const { event } = scenario('PRIVACY_EXPORT_READY', recipient);
    const c = consumer(NOTICE_CONSUMERS.PRIVACY_EXPORT_READY);
    expect(await deliver(db, c, event)).toMatchObject({ outcome: 'applied', result: 'skipped' });
    expect(await markerless(c, event)).toBe('skipped');
    const rows = (await readAuditEvents(db(), { actorId: actorOf(c.name).id })).filter(
      (r) => r.resource_id === event.event_id,
    );
    expect(rows.map((r) => [r.action, r.reason])).toEqual([
      [CONSUMER_NEEDS_PERSON_ACTION, 'ENGAGEMENT_TEMPLATE_NOT_CONFIGURED'],
    ]);
    expect(await noticesFor(recipient)).toEqual([]);
  });

  const TYPES = Object.keys(NOTICE_CONSUMERS) as (keyof typeof NOTICE_CONSUMERS)[];

  test.each(TYPES)(
    "AC-2 %s: one queued notice for the record's own person; a duplicate, a concurrent delivery and a marker-less redelivery create no second",
    async (type) => {
      await ensureCatalogueTemplates(world().app, inTx);
      const recipient = newId();
      const { event, related } = scenario(type, recipient);
      const c = consumer(NOTICE_CONSUMERS[type]);
      const [first, concurrent] = await Promise.all([deliver(db, c, event), deliver(db, c, event)]);
      expect([first.outcome, concurrent.outcome].sort()).toEqual(['applied', 'duplicate']);
      expect((await deliver(db, c, event)).outcome).toBe('duplicate');
      expect(await markerless(c, event)).toBe('skipped');
      const notices = await noticesFor(recipient);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        notification_type: type,
        state: 'QUEUED',
        related_record_id: related,
        source_event_id: event.event_id,
      });
    },
  );

  test('D-6: a person who cannot read in-app notices gets no notice; the preference is not read at creation', async () => {
    await ensureCatalogueTemplates(world().app, inTx);
    const cannot = newId();
    world().answers.set(cannot, { consent: 'UNDECIDED', preference: 'ENABLED' });
    const one = scenario('WORK_COMPLETED', cannot);
    expect(await deliver(db, consumer(NOTICE_CONSUMERS.WORK_COMPLETED), one.event)).toMatchObject({
      result: 'skipped',
    });
    expect(await noticesFor(cannot)).toEqual([]);
    const off = newId();
    world().answers.set(off, { consent: 'NOT_REQUIRED', preference: 'DISABLED' });
    const two = scenario('WORK_COMPLETED', off);
    await deliver(db, consumer(NOTICE_CONSUMERS.WORK_COMPLETED), two.event);
    // created and queued: the send's recheck withholds it (the lagging-projection suite)
    expect((await noticesFor(off)).map((n) => n.state)).toEqual(['QUEUED']);
  });

  test('D-7: an unknown record is recorded once for a person; a recipient port that cannot answer is retried (the delivery fails)', async () => {
    await ensureCatalogueTemplates(world().app, inTx);
    const unknown = envelope(CONSUMED_EVENT_TYPES.TECHNICIAN_ASSIGNED, {
      assignment_id: newId(),
      service_request_id: newId(),
      technician_id: newId(),
      job_offer_id: null,
      assignment_source: 'MANUAL_DISPATCH',
      assigned_at: '2026-11-25T12:00:00.000Z',
    });
    const c = consumer(NOTICE_CONSUMERS.TECHNICIAN_ASSIGNED);
    expect(await deliver(db, c, unknown)).toMatchObject({ result: 'skipped' });
    expect(await markerless(c, unknown)).toBe('skipped');
    const rows = (await readAuditEvents(db(), { actorId: actorOf(c.name).id })).filter(
      (r) => r.resource_id === unknown.event_id,
    );
    expect(rows.map((r) => [r.action, r.reason])).toEqual([
      [CONSUMER_NEEDS_PERSON_ACTION, 'RECORD_UNKNOWN'],
    ]);
    const failing = scenario('TECHNICIAN_ASSIGNED', newId());
    world().owners.set(failing.related, new Error('fulfillment down'));
    await expect(deliver(db, c, failing.event)).rejects.toThrow('fulfillment down');
    // and Customer & Identity down: retried too, nothing created
    const identityDown = newId();
    world().answers.set(identityDown, new Error('identity down'));
    const three = scenario('PRIVACY_EXPORT_READY', identityDown);
    await expect(
      deliver(db, consumer(NOTICE_CONSUMERS.PRIVACY_EXPORT_READY), three.event),
    ).rejects.toMatchObject({ code: 'ENGAGEMENT_PORT_UNAVAILABLE' });
    expect(await noticesFor(identityDown)).toEqual([]);
  });

  test('G-ID-009-4: a question nobody can answer any more makes no notice and no work for a person; a read that fails is retried', async () => {
    await ensureCatalogueTemplates(world().app, inTx);
    const c = consumer(NOTICE_CONSUMERS.HOMEOWNER_QUESTION_ASKED);
    const person = newId();
    const { event, related } = scenario('HOMEOWNER_QUESTION_ASKED', person);
    world().owners.set(related, new Error('fulfillment down'));
    await expect(deliver(db, c, event)).rejects.toThrow('fulfillment down');
    world().owners.set(related, NOBODY_CAN_ANSWER);
    expect(await deliver(db, c, event)).toMatchObject({ outcome: 'applied', result: 'skipped' });
    expect(await markerless(c, event)).toBe('skipped');
    const unknown = scenario('HOMEOWNER_QUESTION_ASKED', newId());
    world().owners.delete(unknown.related);
    await deliver(db, c, unknown.event);
    expect(await noticesFor(person)).toEqual([]);
    // only the unknown request is recorded for a person
    const rows = (await readAuditEvents(db(), { actorId: actorOf(c.name).id })).filter((r) =>
      [event.event_id, unknown.event.event_id].includes(String(r.resource_id)),
    );
    expect(rows.map((r) => [r.resource_id, r.reason])).toEqual([
      [unknown.event.event_id, 'RECORD_UNKNOWN'],
    ]);
  });

  test('FIX-CON-013: every administrator of the company gets one notice, also on a redelivery; who cannot open notices is counted for a person, not named', async () => {
    await ensureCatalogueTemplates(world().app, inTx);
    const c = consumer(NOTICE_CONSUMERS.PAYEE_SETUP_REQUESTED);
    const [first, second, cannot, former] = [newId(), newId(), newId(), newId()];
    const { event, related } = scenario('PAYEE_SETUP_REQUESTED', first);
    world().administrators.set(related, [first, second, cannot]);
    world().answers.set(cannot, { consent: 'UNDECIDED', preference: 'NOT_SET' });
    expect(await deliver(db, c, event)).toMatchObject({ outcome: 'applied', result: 'applied' });
    expect(await markerless(c, event)).toBe('skipped');
    for (const person of [first, second]) {
      expect(await noticesFor(person)).toMatchObject([
        {
          notification_type: 'PAYEE_SETUP_REQUESTED',
          state: 'QUEUED',
          related_record_id: related,
          source_event_id: event.event_id,
        },
      ]);
    }
    expect(await noticesFor(cannot)).toEqual([]);
    expect(await noticesFor(former)).toEqual([]);
    const rows = (await readAuditEvents(db(), { actorId: actorOf(c.name).id })).filter(
      (r) => r.resource_id === event.event_id,
    );
    expect(rows.map((r) => [r.action, r.reason, r.after_summary])).toEqual([
      [
        CONSUMER_NEEDS_PERSON_ACTION,
        'RECIPIENT_CANNOT_READ',
        { consumer: c.name, event_type: event.event_type, people: 1 },
      ],
    ]);
    expect(JSON.stringify(rows)).not.toContain(cannot);
  });

  test('FIX-CON-013: a company without an administrator is recorded once for a person', async () => {
    await ensureCatalogueTemplates(world().app, inTx);
    const c = consumer(NOTICE_CONSUMERS.PAYEE_SETUP_REQUESTED);
    const { event, related } = scenario('PAYEE_SETUP_REQUESTED', newId());
    world().administrators.delete(related);
    expect(await deliver(db, c, event)).toMatchObject({ result: 'skipped' });
    expect(await markerless(c, event)).toBe('skipped');
    const rows = (await readAuditEvents(db(), { actorId: actorOf(c.name).id })).filter(
      (r) => r.resource_id === event.event_id,
    );
    expect(rows.map((r) => [r.action, r.reason])).toEqual([
      [CONSUMER_NEEDS_PERSON_ACTION, 'NO_ADMINISTRATOR'],
    ]);
  });

  test('the preference projection applies only a strictly newer change, and only for a channel Engagement delivers on', async () => {
    const user = newId();
    const c = consumer(PREFERENCE_CHANGED_CONSUMER);
    const change = (enabled: boolean, at: string, channel = 'in_app') =>
      envelope(
        CONSUMED_EVENT_TYPES.COMMUNICATION_PREFERENCE_CHANGED,
        { user_id: user, channel, topic: 'service_updates', enabled },
        { occurred_at: at },
      );
    expect(await deliver(db, c, change(true, '2026-11-25T12:00:00.000Z'))).toMatchObject({
      result: 'applied',
    });
    // an older change arriving late never overwrites the newer one
    expect(await deliver(db, c, change(false, '2026-11-25T11:00:00.000Z'))).toMatchObject({
      result: 'skipped',
    });
    expect(await deliver(db, c, change(false, '2026-11-25T12:00:00.000Z', 'sms'))).toMatchObject({
      result: 'skipped',
    });
    // a later change applies (strictly newer by the event's own instant)
    expect(await deliver(db, c, change(false, '2026-11-25T13:00:00.000Z'))).toMatchObject({
      result: 'applied',
    });
    const rows = await uow((tx) =>
      tx.query<{ channel: string; enabled: boolean }>(
        'SELECT channel, enabled FROM engagement.preference_projections WHERE user_id = $1',
        [user],
      ),
    );
    expect(rows.rows).toEqual([{ channel: 'IN_APP', enabled: false }]);
  });
});
