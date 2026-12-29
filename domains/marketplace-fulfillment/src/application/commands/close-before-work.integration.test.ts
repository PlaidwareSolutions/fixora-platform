import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import type { VisitWork } from '../../domain/value-objects/visit-work.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import { ALL, CHICAGO_REGION, NOW, at } from './application.test-support.js';
import { createWorld } from './part-b.test-support.js';

/**
 * G-FUL-002-1, Q7a, against a real PostgreSQL and the REAL outbox: staff record their tries to reach a
 * homeowner and close the job before its work starts. The fixture rule asks for 2 tries and 24 hours.
 * Every refusal writes nothing.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
const PRECONDITION = 'FULFILLMENT_PRECONDITION_NOT_MET';
const FORBIDDEN = 'FULFILLMENT_ACTOR_NOT_PERMITTED';
const UNREADABLE = 'FULFILLMENT_PORT_UNAVAILABLE';
const CLOSED_EVENT = 'fixora.marketplace_fulfillment.request_closed_before_work';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

describe('Q7a: staff close a job before its work starts', { timeout: 120_000 }, () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare, outbox, readOutbox: readOutboxEvents });
  const { inTx, user, parties } = world;
  let app = undefined as unknown as ReturnType<typeof world.build>['app'];
  beforeAll(() => {
    app = world.build().app;
  });
  afterEach(() => {
    parties.down.clear();
    world.resetClock();
  });
  const STAFF = randomUUID();
  type App = typeof app;

  /** A request that waits for a person, never assigned. */
  async function waiting() {
    const seeded = await world.seedOffering([world.technician().technicianId], { offers: false });
    await inTx((tx) =>
      app.commands.escalateManualDispatch(tx, {
        actor: user(STAFF),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        reasonCode: 'CUSTOMER_SCHEDULING_CONFLICT',
      }),
    );
    return seeded;
  }
  /** A request that had a technician, who was taken off it. */
  async function takenOver() {
    const t = world.technician();
    const seeded = await world.seedAssigned(t.technicianId);
    const taken = await inTx(async (tx) =>
      app.commands.takeOverServiceRequest(tx, {
        actor: user(STAFF),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        expectedVersion: (await world.loadRequest(seeded.requestId)).version,
        reasonCode: 'CUSTOMER_REQUEST',
      }),
    );
    return { ...seeded, ...t, assignmentId: taken.data.ended_assignment.id };
  }

  const fingerprint = async (requestId: string): Promise<string> => {
    const count = async (table: string) =>
      (
        await inTx((tx) =>
          tx.query(`SELECT count(*) AS n FROM fulfillment.${table} WHERE service_request_id = $1`, [
            requestId,
          ]),
        )
      ).rows;
    const { state, version } = await world.loadRequest(requestId);
    return JSON.stringify([
      state,
      version,
      await count('fulfillment_decisions'),
      await count('dispatch_attempts'),
      (await world.eventsOfRequest(requestId)).length,
    ]);
  };
  const contact = (
    requestId: string,
    outcome = 'NOT_REACHED',
    call: { channel?: unknown; staff?: string; operationId?: string; app?: App } = {},
  ) =>
    inTx((tx) =>
      (call.app ?? app).commands.recordHomeownerContact(tx, {
        actor: user(call.staff ?? STAFF),
        operationId: call.operationId ?? randomUUID(),
        requestId,
        channel: 'channel' in call ? call.channel : 'PHONE',
        outcome,
      }),
    );
  interface Close {
    readonly reason?: string;
    readonly work?: VisitWork | null;
    /** What the second read says; the first one again by default. */
    readonly then?: VisitWork | null;
    readonly assignmentId?: string;
    readonly staff?: string;
    readonly version?: unknown;
    readonly operationId?: string;
    readonly app?: App;
  }
  const close = async (requestId: string, call: Close = {}) => {
    const version = 'version' in call ? call.version : (await world.loadRequest(requestId)).version;
    let reads = 0;
    return inTx((tx) =>
      (call.app ?? app).commands.closeServiceRequestBeforeWork(tx, {
        actor: user(call.staff ?? STAFF),
        operationId: call.operationId ?? randomUUID(),
        requestId,
        expectedVersion: version,
        reasonCode: call.reason ?? 'HOMEOWNER_NOT_REACHED',
        readWork: () => {
          reads += 1;
          const work = reads > 1 && 'then' in call ? call.then : call.work;
          return work === null
            ? Promise.reject(new Error('service execution is down'))
            : Promise.resolve(
                work === undefined
                  ? []
                  : [{ assignmentId: call.assignmentId ?? randomUUID(), work }],
              );
        },
      }),
    );
  };
  const refused = async (requestId: string, call: Close, code: string, precondition?: string) => {
    const before = await fingerprint(requestId);
    const error = await appRejection(close(requestId, call));
    expect(error.code).toBe(code);
    if (precondition !== undefined) expect(error.details).toEqual({ precondition });
    expect(await fingerprint(requestId)).toBe(before);
  };
  /** Two tries, the first a day ago. */
  async function triedEnough(requestId: string): Promise<void> {
    await contact(requestId);
    world.setNow(new Date(NOW.getTime() + 24 * HOUR));
    await contact(requestId, 'NOT_REACHED', { channel: 'EMAIL' });
  }

  test('after enough tries and enough waiting the job is closed, audited and announced, with the tries in no event', async () => {
    const { requestId } = await waiting();
    await triedEnough(requestId);
    const before = await world.loadRequest(requestId);
    const done = await close(requestId);
    expect(done.outcome).toBe('changed');
    expect(done.data).toMatchObject({
      request: { id: requestId, state: 'CANCELLED' },
      homeowner_contacts: [
        { channel: 'PHONE', outcome: 'NOT_REACHED', recorded_at: NOW.toISOString() },
        { channel: 'EMAIL', outcome: 'NOT_REACHED' },
      ],
    });
    const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (row) => row.resource_id === requestId,
    );
    expect(
      audit
        .map((row) => row.action)
        .filter((action) => action !== 'service_request.escalate')
        .sort(),
    ).toEqual([
      'service_request.close_before_work',
      'service_request.record_homeowner_contact',
      'service_request.record_homeowner_contact',
    ]);
    // each try is kept with its way and its result, and the decision of the rule stands beside the close
    expect(
      audit
        .filter((row) => row.action === 'service_request.record_homeowner_contact')
        .map((row) => row.reason)
        .sort(),
    ).toEqual(['HOMEOWNER_EMAIL_NOT_REACHED', 'HOMEOWNER_PHONE_NOT_REACHED']);
    const decisions = await inTx((tx) =>
      tx.query(
        `SELECT policy_name, policy_version, decision_code, reason_codes
           FROM fulfillment.fulfillment_decisions
          WHERE service_request_id = $1 AND (policy_name = $2 OR decision_code = 'REQUEST_CANCELLED')
          ORDER BY policy_name NULLS LAST`,
        [requestId, 'fulfillment.unreached-homeowner'],
      ),
    );
    expect(decisions.rows).toEqual([
      {
        policy_name: 'fulfillment.unreached-homeowner',
        policy_version: 1,
        decision_code: 'ALLOW',
        reason_codes: ['ATTEMPTS_ENOUGH'],
      },
      {
        policy_name: null,
        policy_version: null,
        decision_code: 'REQUEST_CANCELLED',
        reason_codes: ['HOMEOWNER_NOT_REACHED', 'CLOSED_BY_STAFF'],
      },
    ]);
    // the homeowner is told that Fixora closed it, and why
    expect((await app.queries.getServiceRequest(requestId)).closed_by_staff).toEqual({
      reason_code: 'HOMEOWNER_NOT_REACHED',
    });
    expect(audit.find((row) => row.action === 'service_request.close_before_work')).toMatchObject({
      reason: 'HOMEOWNER_NOT_REACHED',
      before_summary: { state: 'MANUAL_DISPATCH', version: before.version },
      after_summary: { state: 'CANCELLED', contact_attempts: 2, policy_version: 'v1' },
    });
    const events = await world.eventsOfRequest(requestId);
    const closed = events.filter((e) => e.event_type === CLOSED_EVENT);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ actor_type: 'user', actor_id: STAFF });
    expect(closed[0]?.payload_json).toEqual({
      service_request_id: requestId,
      state: 'CANCELLED',
      reason_code: 'HOMEOWNER_NOT_REACHED',
      closed_at: (await world.loadRequest(requestId)).stateChangedAt.toISOString(),
    });
    expect(JSON.stringify(events.map((e) => e.payload_json))).not.toContain('PHONE');
    // closed is closed: no second close, no more tries
    await refused(requestId, {}, 'FULFILLMENT_INVALID_STATE_TRANSITION');
    expect((await appRejection(contact(requestId))).details).toEqual({
      precondition: 'REQUEST_NOT_MANUAL_DISPATCH',
    });
  });

  test('one try too few, or one hour too early: refused; a talk with the homeowner ends the tries before it', async () => {
    const { requestId } = await waiting();
    await refused(requestId, {}, PRECONDITION, 'CONTACT_ATTEMPTS_TOO_FEW');
    await contact(requestId);
    world.setNow(new Date(NOW.getTime() + 24 * HOUR - 1));
    await refused(requestId, {}, PRECONDITION, 'CONTACT_ATTEMPTS_TOO_FEW');
    await contact(requestId);
    await refused(requestId, {}, PRECONDITION, 'CONTACT_ATTEMPTS_TOO_RECENT');
    world.setNow(new Date(NOW.getTime() + 24 * HOUR));
    await contact(requestId, 'WANTS_TO_GO_ON');
    await refused(requestId, {}, PRECONDITION, 'CONTACT_ATTEMPTS_TOO_FEW');
    // two calls at the same moment are one try, however long ago they were
    await contact(requestId);
    await contact(requestId);
    world.setNow(new Date(NOW.getTime() + 48 * HOUR));
    await refused(requestId, {}, PRECONDITION, 'CONTACT_ATTEMPTS_TOO_FEW');
    await contact(requestId);
    expect((await close(requestId)).outcome).toBe('changed');
  });

  test('the time between two tries is counted in real minutes: 10 are not 30', async () => {
    const { requestId } = await waiting();
    await contact(requestId);
    world.setNow(new Date(NOW.getTime() + 10 * MINUTE));
    await contact(requestId);
    world.setNow(new Date(NOW.getTime() + 48 * HOUR));
    await refused(requestId, {}, PRECONDITION, 'CONTACT_ATTEMPTS_TOO_FEW');

    const { requestId: apart } = await waiting();
    await contact(apart);
    world.setNow(new Date(NOW.getTime() + 48 * HOUR + 30 * MINUTE));
    await contact(apart);
    world.setNow(new Date(NOW.getTime() + 96 * HOUR));
    expect((await close(apart)).outcome).toBe('changed');
  });

  test('tries made before a technician was found do not count for the round after', async () => {
    const { requestId } = await waiting();
    await triedEnough(requestId);
    const next = world.technician();
    await inTx((tx) =>
      app.commands.assignTechnician(tx, {
        actor: user(STAFF),
        operationId: randomUUID(),
        requestId,
        assigneeTechnicianId: next.technicianId,
      }),
    );
    await refused(requestId, {}, 'FULFILLMENT_INVALID_STATE_TRANSITION');
    await inTx(async (tx) =>
      app.commands.takeOverServiceRequest(tx, {
        actor: user(STAFF),
        operationId: randomUUID(),
        requestId,
        expectedVersion: (await world.loadRequest(requestId)).version,
        reasonCode: 'CUSTOMER_REQUEST',
      }),
    );
    await refused(requestId, {}, PRECONDITION, 'CONTACT_ATTEMPTS_TOO_FEW');
  });

  test('without a version in force, with a placeholder where none is accepted, or with no policy source: closed for nobody', async () => {
    const { requestId } = await waiting();
    await triedEnough(requestId);
    const { 'fulfillment.unreached-homeowner': rule, ...others } = ALL;
    expect(rule).toBeDefined();
    const none = world.build({ active: others }).app;
    await refused(requestId, { app: none }, PRECONDITION, 'CONTACT_RULE_NOT_SET');
    const production = world.build({ acceptPlaceholderValues: false }).app;
    await refused(requestId, { app: production }, PRECONDITION, 'CONTACT_RULE_NOT_SET');
    const down = world.build({
      policyOptions: { onEvaluate: () => Promise.reject(new Error('down')) },
    }).app;
    await refused(requestId, { app: down }, 'FULFILLMENT_POLICY_UNAVAILABLE');
    const decided = world.build({
      active: { ...others, 'fulfillment.unreached-homeowner': { ...rule, placeholder: false } },
      acceptPlaceholderValues: false,
    }).app;
    expect((await close(requestId, { app: decided })).outcome).toBe('changed');
  });

  test('the homeowner asked: closed at once, only while that is the last thing they said, and without the rule', async () => {
    const { requestId } = await waiting();
    const asked = {
      reason: 'HOMEOWNER_ASKED',
      app: world.build({ active: {}, acceptPlaceholderValues: false }).app,
    };
    await refused(requestId, asked, PRECONDITION, 'HOMEOWNER_DID_NOT_ASK');
    await contact(requestId);
    await refused(requestId, asked, PRECONDITION, 'HOMEOWNER_DID_NOT_ASK');
    await contact(requestId, 'ASKED_TO_CLOSE');
    await contact(requestId, 'WANTS_TO_GO_ON');
    await refused(requestId, asked, PRECONDITION, 'HOMEOWNER_DID_NOT_ASK');
    await contact(requestId, 'ASKED_TO_CLOSE');
    await contact(requestId);
    expect((await close(requestId, asked)).data.request.state).toBe('CANCELLED');
    const events = await world.eventsOfRequest(requestId);
    expect(events.at(-1)?.payload_json).toMatchObject({ reason_code: 'HOMEOWNER_ASKED' });
  });

  test('G-FUL-007-1: a planned visit is ended first: by the takeover before its day, by the ending of the visit on it', async () => {
    for (const day of ['before', 'on'] as const) {
      world.resetClock();
      const t = world.technician();
      const { requestId } = await world.seedAssigned(t.technicianId, {
        serviceRegionId: CHICAGO_REGION,
      });
      const visit = await inTx((tx) =>
        app.commands.scheduleAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          requestId,
          windowStartsAt: at('2026-11-12T10:00:00Z'),
          windowEndsAt: at('2026-11-12T12:00:00Z'),
        }),
      );
      const appointmentId = visit.data.appointment.id;
      const move = (command: 'markTechnicianEnRoute' | 'markTechnicianArrived') =>
        inTx((tx) =>
          app.commands[command](tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
            appointmentId,
          }),
        );
      const staff = async () => ({
        actor: user(STAFF),
        operationId: randomUUID(),
        requestId,
        expectedVersion: (await world.loadRequest(requestId)).version,
      });
      const takeOver = async () => {
        const by = await staff();
        return inTx((tx) =>
          app.commands.takeOverServiceRequest(tx, { ...by, reasonCode: 'CUSTOMER_REQUEST' }),
        );
      };
      if (day === 'on') {
        await world.visitDayHasCome(appointmentId);
        await move('markTechnicianEnRoute');
        await move('markTechnicianArrived');
      } else {
        expect((await appRejection(move('markTechnicianEnRoute'))).details).toEqual({
          precondition: 'VISIT_DAY_NOT_REACHED',
        });
      }
      // while a technician has the job there is nothing to record and nothing to close
      expect((await appRejection(contact(requestId))).details, day).toEqual({
        precondition: 'REQUEST_NOT_MANUAL_DISPATCH',
      });
      await refused(requestId, {}, 'FULFILLMENT_INVALID_STATE_TRANSITION');
      if (day === 'on') {
        expect((await appRejection(takeOver())).details).toMatchObject({
          precondition: 'VISIT_UNDER_WAY',
        });
        const by = await staff();
        await inTx((tx) =>
          app.commands.endVisitUnderWay(tx, {
            ...by,
            nextStep: 'REPLACE',
            reasonCode: 'TECHNICIAN_UNAVAILABLE',
            readWork: () => Promise.resolve([]),
          }),
        );
      } else {
        await takeOver();
      }
      await triedEnough(requestId);
      expect((await close(requestId)).data.request.state, day).toBe('CANCELLED');
    }
  });

  test('work that has started, is done or cannot be read refuses both reasons', async () => {
    const j = await takenOver();
    await contact(j.requestId, 'ASKED_TO_CLOSE');
    await triedEnough(j.requestId);
    const cases = [
      ['STARTED', PRECONDITION, 'WORK_STARTED'],
      ['STOP_CONFIRMED', PRECONDITION, 'WORK_STARTED'],
      ['COMPLETED', PRECONDITION, 'WORK_COMPLETED'],
      ['NOT_KNOWN', UNREADABLE, undefined],
      ['SOMETHING_NEW' as VisitWork, UNREADABLE, undefined],
      [null, UNREADABLE, undefined],
    ] as const;
    for (const reason of ['HOMEOWNER_ASKED', 'HOMEOWNER_NOT_REACHED']) {
      for (const [work, code, precondition] of cases) {
        const { assignmentId } = j;
        await refused(j.requestId, { reason, work, assignmentId }, code, precondition);
      }
    }
    // committed while the job is being closed: the second read refuses it, and nothing stays written
    for (const [then, code, precondition] of cases) {
      const { assignmentId } = j;
      await refused(j.requestId, { work: 'NOT_STARTED', then, assignmentId }, code, precondition);
    }
    const done = await close(j.requestId, { work: 'NOT_STARTED', assignmentId: j.assignmentId });
    expect(done.data.request.state).toBe('CANCELLED');
  });

  test('a person with a tie to the job neither records nor closes; without the facts nobody does', async () => {
    const never = await waiting();
    const before = await takenOver();
    await contact(never.requestId, 'ASKED_TO_CLOSE');
    await contact(before.requestId, 'ASKED_TO_CLOSE');
    const asked = { reason: 'HOMEOWNER_ASKED' };
    const neighbour = randomUUID();
    const colleague = randomUUID();
    parties.homesOf.set(neighbour, [(await world.loadRequest(never.requestId)).propertyId]);
    parties.companiesOf.set(colleague, [world.companyOf(before.technicianId)]);
    const tied = [
      [never.requestId, never.requester],
      [never.requestId, neighbour],
      [before.requestId, before.requester],
      [before.requestId, before.userId],
      [before.requestId, colleague],
    ] as const;
    for (const [requestId, staff] of tied) {
      await refused(requestId, { ...asked, staff }, FORBIDDEN);
      expect((await appRejection(contact(requestId, 'NOT_REACHED', { staff }))).code).toBe(
        FORBIDDEN,
      );
    }
    parties.down.add('propertyIdsOfUser');
    for (const { requestId } of [never, before]) {
      await refused(requestId, asked, UNREADABLE);
      expect((await appRejection(contact(requestId))).code).toBe(UNREADABLE);
    }
    parties.down.clear();
    const alone = world.build({ noParties: true }).app;
    await refused(never.requestId, { ...asked, app: alone }, UNREADABLE);
  });

  test('a close that did not see the last try is refused, in both orders of the race', async () => {
    const { requestId } = await waiting();
    await contact(requestId, 'ASKED_TO_CLOSE');
    const { version } = await world.loadRequest(requestId);
    await contact(requestId, 'WANTS_TO_GO_ON');
    await refused(requestId, { reason: 'HOMEOWNER_ASKED', version }, 'VERSION_CONFLICT');
    await contact(requestId, 'ASKED_TO_CLOSE');
    const results = await Promise.allSettled([
      close(requestId, { reason: 'HOMEOWNER_ASKED' }),
      contact(requestId, 'WANTS_TO_GO_ON'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const { state } = await world.loadRequest(requestId);
    expect(state).toBe(results[0].status === 'fulfilled' ? 'CANCELLED' : 'MANUAL_DISPATCH');
  });

  test('the same operation again changes nothing and says what is recorded', async () => {
    const { requestId } = await waiting();
    const operationId = randomUUID();
    const first = await contact(requestId, 'ASKED_TO_CLOSE', { operationId });
    const again = await contact(requestId, 'ASKED_TO_CLOSE', { operationId });
    expect(again).toMatchObject({ outcome: 'unchanged', data: first.data });
    const closing = { reason: 'HOMEOWNER_ASKED', operationId: randomUUID() };
    const { version } = await world.loadRequest(requestId);
    const done = await close(requestId, closing);
    expect(await close(requestId, { ...closing, version })).toMatchObject({
      outcome: 'unchanged',
      data: done.data,
    });
    const events = await world.eventsOfRequest(requestId);
    expect(events.filter((e) => e.event_type === CLOSED_EVENT)).toHaveLength(1);
  });

  test('malformed input is refused by name, before anything is read', async () => {
    const { requestId } = await waiting();
    const fieldsOf = async (work: Promise<unknown>) => (await appRejection(work)).details;
    expect(await fieldsOf(contact(requestId, 'BUSY'))).toEqual({ fields: ['outcome'] });
    expect(await fieldsOf(contact(requestId, 'NOT_REACHED', { channel: 'phone' }))).toEqual({
      fields: ['channel'],
    });
    expect(await fieldsOf(close(requestId, { reason: 'CUSTOMER_REQUEST' }))).toEqual({
      fields: ['reasonCode'],
    });
    for (const version of [0, '3', undefined]) {
      expect(await fieldsOf(close(requestId, { version }))).toEqual({
        fields: ['expectedVersion'],
      });
    }
  });

  test('staff read the tries with the request, and the list of open requests stays as it was', async () => {
    const { requestId } = await waiting();
    expect((await app.queries.getDispatchRequest(requestId)).homeowner_contacts).toEqual([]);
    await contact(requestId, 'NOT_REACHED', { channel: 'TEXT_MESSAGE' });
    expect((await app.queries.getDispatchRequest(requestId)).homeowner_contacts).toEqual([
      {
        channel: 'TEXT_MESSAGE',
        outcome: 'NOT_REACHED',
        recorded_at: at(NOW.toISOString()).toISOString(),
      },
    ]);
    const listed = (await app.queries.listOpenDispatchExceptions()).find(
      (r) => r.service_request_id === requestId,
    );
    expect(listed).toBeDefined();
    expect(listed).not.toHaveProperty('homeowner_contacts');
  });
});
