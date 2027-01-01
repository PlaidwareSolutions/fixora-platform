import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import { NO_WORK, NOW } from './application.test-support.js';
import { createWorld } from './part-b.test-support.js';

/**
 * G-ID-009-4, step 1, against a real PostgreSQL and the REAL outbox: staff ask the homeowner in the app if Fixora should go on
 * looking. The fixture rule for an unreached homeowner is a placeholder and asks for 2 tries and 24
 * hours. Every refusal writes nothing.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
const FORBIDDEN = 'FULFILLMENT_ACTOR_NOT_PERMITTED';
const PRECONDITION = 'FULFILLMENT_PRECONDITION_NOT_MET';
const HOUR = 60 * 60 * 1000;

describe('G-ID-009-4: the question to the homeowner in the app', { timeout: 120_000 }, () => {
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
  const op = () => randomUUID();

  async function waiting() {
    const seeded = await world.seedOffering([world.technician().technicianId], { offers: false });
    await inTx((tx) =>
      app.commands.escalateManualDispatch(tx, {
        actor: user(STAFF),
        operationId: op(),
        requestId: seeded.requestId,
        reasonCode: 'CUSTOMER_SCHEDULING_CONFLICT',
      }),
    );
    return seeded;
  }
  const ask = (requestId: string, call: { staff?: string; operationId?: string; app?: App } = {}) =>
    inTx((tx) =>
      (call.app ?? app).commands.askHomeowner(tx, {
        actor: user(call.staff ?? STAFF),
        operationId: call.operationId ?? op(),
        requestId,
      }),
    );
  const read = (requestId: string, requester: string, mayCancel = true) =>
    app.queries.getServiceRequest(requestId, { userId: requester, mayCancel, readWork: NO_WORK });
  const questionId = async (requestId: string, requester: string): Promise<string> => {
    const { question } = await read(requestId, requester);
    if (question === undefined) throw new Error('no open question');
    return question.question_id;
  };
  const yes = (
    requestId: string,
    person: string,
    question: string,
    answer: unknown = 'KEEP_LOOKING',
  ) =>
    inTx((tx) =>
      app.commands.answerHomeownerQuestion(tx, {
        actor: user(person),
        operationId: op(),
        requestId,
        questionId: question,
        answer,
      }),
    );
  const contact = (requestId: string, outcome = 'NOT_REACHED') =>
    inTx((tx) =>
      app.commands.recordHomeownerContact(tx, {
        actor: user(STAFF),
        operationId: op(),
        requestId,
        channel: 'PHONE',
        outcome,
      }),
    );
  const close = async (requestId: string, reasonCode: string, version?: number) => {
    const expectedVersion = version ?? (await world.loadRequest(requestId)).version;
    return inTx((tx) =>
      app.commands.closeServiceRequestBeforeWork(tx, {
        actor: user(STAFF),
        operationId: op(),
        requestId,
        expectedVersion,
        reasonCode,
        readWork: () => Promise.resolve([]),
      }),
    );
  };
  const cancel = (requestId: string, person: string) =>
    inTx((tx) =>
      app.commands.cancelServiceRequest(tx, {
        actor: user(person),
        operationId: op(),
        requestId,
        reasonCode: 'NO_LONGER_NEEDED',
        readWork: NO_WORK,
      }),
    );
  const assign = async (requestId: string) => {
    const next = world.technician();
    return inTx((tx) =>
      app.commands.assignTechnician(tx, {
        actor: user(STAFF),
        operationId: op(),
        requestId,
        assigneeTechnicianId: next.technicianId,
      }),
    );
  };
  const takeOver = async (requestId: string) => {
    const { version } = await world.loadRequest(requestId);
    return inTx((tx) =>
      app.commands.takeOverServiceRequest(tx, {
        actor: user(STAFF),
        operationId: op(),
        requestId,
        expectedVersion: version,
        reasonCode: 'CUSTOMER_REQUEST',
      }),
    );
  };
  const attemptsOf = async (requestId: string) =>
    (
      await inTx((tx) =>
        tx.query<{ outcome_code: string; mode: string; actor_user_id: string | null }>(
          `SELECT outcome_code, mode, actor_user_id FROM fulfillment.dispatch_attempts
            WHERE service_request_id = $1 ORDER BY attempt_number`,
          [requestId],
        ),
      )
    ).rows;
  const auditOf = async (requestId: string, actorId: string) =>
    (await readAuditEvents(db(), { actorId })).filter((row) => row.resource_id === requestId);
  const fingerprint = async (requestId: string, people: readonly string[]) => {
    const audits = await Promise.all(people.map((one) => auditOf(requestId, one)));
    const { state, version } = await world.loadRequest(requestId);
    return JSON.stringify([
      state,
      version,
      await attemptsOf(requestId),
      (await world.eventsOfRequest(requestId)).length,
      audits.map((rows) => rows.length),
    ]);
  };
  /** The work is refused by that code, and nothing at all is written. */
  const refused = async (
    requestId: string,
    person: string,
    work: () => Promise<unknown>,
    precondition: string,
    code = PRECONDITION,
  ) => {
    const before = await fingerprint(requestId, [STAFF, person]);
    const error = await appRejection(work());
    expect(error.code).toBe(code);
    if (code === PRECONDITION) expect(error.details).toEqual({ precondition });
    expect(await fingerprint(requestId, [STAFF, person])).toBe(before);
  };

  test('each question is announced once, in its own transaction; a repeat, a refusal and an answer announce nothing', async () => {
    const { requestId, requester } = await waiting();
    const announced = async () =>
      (await world.eventsOfRequest(requestId))
        .filter(
          (event) => event.event_type === 'fixora.marketplace_fulfillment.homeowner_question_asked',
        )
        .map((event) => [event.actor_type, event.actor_id, event.payload_json]);
    expect(await announced()).toEqual([]);
    const operationId = op();
    const first = await ask(requestId, { operationId });
    const asked = [
      'user',
      STAFF,
      { service_request_id: requestId, asked_at: first.data.homeowner_question.asked_at },
    ];
    expect(await announced()).toEqual([asked]);
    await ask(requestId, { operationId });
    await expect(ask(requestId)).rejects.toThrow();
    expect(await announced()).toEqual([asked]);
    await yes(requestId, requester, await questionId(requestId, requester));
    expect(await announced()).toEqual([asked]);
    await ask(requestId);
    expect(await announced()).toHaveLength(2);
  });

  test('asked, seen by the requester, answered: two attempts, two audit rows, one event', async () => {
    const { requestId, requester } = await waiting();
    const none = await app.queries.getDispatchRequest(requestId);
    expect(none.homeowner_wish).toBe('NOT_SAID');
    expect(none).not.toHaveProperty('homeowner_question');
    expect(await read(requestId, requester)).not.toHaveProperty('question');
    const events = (await world.eventsOfRequest(requestId)).length;
    const asked = await ask(requestId);
    const { version } = await world.loadRequest(requestId);
    expect(asked).toMatchObject({
      outcome: 'changed',
      data: {
        request: { id: requestId, state: 'MANUAL_DISPATCH', version },
        homeowner_question: { asked_at: NOW.toISOString(), answered_at: null, open: true },
      },
    });
    const id = await questionId(requestId, requester);
    expect((await read(requestId, requester)).question).toEqual({
      question_id: id,
      asked_at: NOW.toISOString(),
    });
    world.setNow(new Date(NOW.getTime() + HOUR));
    const done = await yes(requestId, requester, id);
    expect(done).toMatchObject({
      outcome: 'changed',
      data: { request: { id: requestId, state: 'MANUAL_DISPATCH', version: version + 1 } },
    });
    expect(await read(requestId, requester)).not.toHaveProperty('question');
    const seen = await app.queries.getDispatchRequest(requestId);
    expect(seen).toMatchObject({
      homeowner_wish: 'WANTS_TO_GO_ON',
      homeowner_contacts: [],
      homeowner_question: {
        asked_at: NOW.toISOString(),
        answered_at: new Date(NOW.getTime() + HOUR).toISOString(),
        open: false,
      },
    });
    expect((await attemptsOf(requestId)).slice(-2)).toEqual([
      { outcome_code: 'APP_QUESTION_ASKED', mode: 'MANUAL', actor_user_id: STAFF },
      { outcome_code: 'APP_QUESTION_KEEP_LOOKING', mode: 'MANUAL', actor_user_id: requester },
    ]);
    expect((await auditOf(requestId, STAFF)).at(-1)).toMatchObject({
      action: 'service_request.ask_homeowner',
      reason: 'APP_QUESTION_ASKED',
      after_summary: { authority: 'dispatch.assign', version },
    });
    expect((await auditOf(requestId, requester)).at(-1)).toMatchObject({
      action: 'service_request.answer_homeowner_question',
      reason: 'APP_QUESTION_KEEP_LOOKING',
      after_summary: { authority: 'service-request.cancel', version: version + 1 },
    });
    expect(await world.eventsOfRequest(requestId)).toHaveLength(events + 1);
    // no staff id and no name of who asked leaves by either read
    expect(JSON.stringify([seen, await read(requestId, requester)])).not.toContain(STAFF);
  });

  test('one question at a time, also for two staff members at once; after the answer another one may follow', async () => {
    const { requestId, requester } = await waiting();
    const both = await Promise.allSettled([
      ask(requestId),
      ask(requestId, { staff: randomUUID() }),
    ]);
    expect(both.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
    const askedOnce = (await attemptsOf(requestId)).filter(
      (one) => one.outcome_code === 'APP_QUESTION_ASKED',
    );
    expect(askedOnce).toHaveLength(1);
    await refused(requestId, requester, () => ask(requestId), 'QUESTION_OPEN');
    const first = await questionId(requestId, requester);
    await yes(requestId, requester, first);
    await ask(requestId);
    const second = await questionId(requestId, requester);
    expect(second).not.toBe(first);
    // an old page answers its own question, never the new one
    expect((await yes(requestId, requester, first)).outcome).toBe('unchanged');
    expect(await questionId(requestId, requester)).toBe(second);
  });

  test('the same ask again changes nothing', async () => {
    const { requestId } = await waiting();
    const operationId = op();
    const first = await ask(requestId, { operationId });
    expect(await ask(requestId, { operationId })).toMatchObject({
      outcome: 'unchanged',
      data: first.data,
    });
  });

  test('refused as Production composes it, before the owner approved the words', async () => {
    const { requestId, requester } = await waiting();
    const production = world.build({ acceptPlaceholderValues: false }).app;
    await refused(
      requestId,
      requester,
      () => ask(requestId, { app: production }),
      'QUESTION_WORDING_NOT_SET',
    );
  });

  test('only while the request waits for a person, and never by somebody with a tie to the job', async () => {
    const { requestId, requester } = await waiting();
    const neighbour = randomUUID();
    parties.homesOf.set(neighbour, [(await world.loadRequest(requestId)).propertyId]);
    for (const staff of [requester, neighbour]) {
      await refused(requestId, staff, () => ask(requestId, { staff }), '', FORBIDDEN);
    }
    parties.down.add('propertyIdsOfUser');
    await refused(requestId, requester, () => ask(requestId), '', 'FULFILLMENT_PORT_UNAVAILABLE');
    parties.down.clear();
    await assign(requestId);
    await refused(requestId, requester, () => ask(requestId), 'REQUEST_NOT_MANUAL_DISPATCH');
  });

  test('only the requester who may cancel gets the question, and only the requester answers', async () => {
    const { requestId, requester } = await waiting();
    await ask(requestId);
    const id = await questionId(requestId, requester);
    const secondOwner = randomUUID();
    parties.homesOf.set(secondOwner, [(await world.loadRequest(requestId)).propertyId]);
    expect(await read(requestId, secondOwner)).not.toHaveProperty('question');
    expect(await read(requestId, requester, false)).not.toHaveProperty('question');
    expect(await app.queries.getServiceRequest(requestId)).not.toHaveProperty('question');
    for (const person of [secondOwner, STAFF, randomUUID()]) {
      await refused(requestId, person, () => yes(requestId, person, id), '', FORBIDDEN);
    }
  });

  test('the order of the checks: the requester, the question, the same answer, the state, a question that is over', async () => {
    const { requestId, requester } = await waiting();
    const stranger = randomUUID();
    // 1 before 2: a stranger learns nothing about the question, not even that it does not exist
    await refused(requestId, stranger, () => yes(requestId, stranger, op()), '', FORBIDDEN);
    // 2: unknown, of another request, or the id of an attempt that is no question
    const other = await waiting();
    await ask(other.requestId);
    const foreign = await questionId(other.requestId, other.requester);
    await contact(requestId);
    const attempt = await inTx((tx) =>
      tx.query<{ id: string }>(
        `SELECT id FROM fulfillment.dispatch_attempts
          WHERE service_request_id = $1 ORDER BY attempt_number DESC LIMIT 1`,
        [requestId],
      ),
    );
    for (const id of [op(), foreign, attempt.rows[0]?.id ?? '']) {
      await refused(
        requestId,
        requester,
        () => yes(requestId, requester, id),
        'QUESTION_NOT_FOUND',
      );
    }
    // 5: a talk ended it
    await ask(requestId);
    const over = await questionId(requestId, requester);
    await contact(requestId, 'WANTS_TO_GO_ON');
    expect(await read(requestId, requester)).not.toHaveProperty('question');
    expect((await app.queries.getDispatchRequest(requestId)).homeowner_question).toMatchObject({
      answered_at: null,
      open: false,
    });
    await refused(requestId, requester, () => yes(requestId, requester, over), 'QUESTION_OVER');
    await ask(requestId);
    const answered = await questionId(requestId, requester);
    await yes(requestId, requester, answered);
    await assign(requestId);
    // 2 before 4
    await refused(
      requestId,
      requester,
      () => yes(requestId, requester, op()),
      'QUESTION_NOT_FOUND',
    );
    // 4 before 5
    await refused(
      requestId,
      requester,
      () => yes(requestId, requester, over),
      'REQUEST_NOT_MANUAL_DISPATCH',
    );
    // 1 before 3
    await refused(requestId, stranger, () => yes(requestId, stranger, answered), '', FORBIDDEN);
    // 3 before 4: the same yes after an assignment is accepted and writes nothing
    const before = await fingerprint(requestId, [STAFF, requester]);
    expect(await yes(requestId, requester, answered)).toMatchObject({
      outcome: 'unchanged',
      data: { request: { state: 'ASSIGNED' } },
    });
    expect(await fingerprint(requestId, [STAFF, requester])).toBe(before);
  });

  test('a question of an earlier round never comes back', async () => {
    const { requestId, requester } = await waiting();
    await ask(requestId);
    const old = await questionId(requestId, requester);
    await assign(requestId);
    expect(await read(requestId, requester)).not.toHaveProperty('question');
    expect((await app.queries.getDispatchRequest(requestId)).homeowner_question?.open).toBe(false);
    await takeOver(requestId);
    expect(await read(requestId, requester)).not.toHaveProperty('question');
    expect(await app.queries.getDispatchRequest(requestId)).not.toHaveProperty(
      'homeowner_question',
    );
    await refused(requestId, requester, () => yes(requestId, requester, old), 'QUESTION_OVER');
    expect((await ask(requestId)).outcome).toBe('changed');
  });

  test('a yes after "asked to close" takes the wish back: closing because the homeowner asked is refused', async () => {
    const { requestId, requester } = await waiting();
    await contact(requestId, 'ASKED_TO_CLOSE');
    await ask(requestId);
    // the open question alone changes nothing about the wish
    expect((await app.queries.getDispatchRequest(requestId)).homeowner_wish).toBe('ASKED_TO_CLOSE');
    await yes(requestId, requester, await questionId(requestId, requester));
    await refused(
      requestId,
      requester,
      () => close(requestId, 'HOMEOWNER_ASKED'),
      'HOMEOWNER_DID_NOT_ASK',
    );
  });

  test('while a question waits, a close because the homeowner asked is refused; their wish recorded again ends the question', async () => {
    const { requestId, requester } = await waiting();
    await contact(requestId, 'ASKED_TO_CLOSE');
    await ask(requestId);
    await refused(requestId, requester, () => close(requestId, 'HOMEOWNER_ASKED'), 'QUESTION_OPEN');
    // a try without an answer ends nothing
    await contact(requestId);
    await refused(requestId, requester, () => close(requestId, 'HOMEOWNER_ASKED'), 'QUESTION_OPEN');
    await contact(requestId, 'ASKED_TO_CLOSE');
    expect(await read(requestId, requester)).not.toHaveProperty('question');
    expect((await close(requestId, 'HOMEOWNER_ASKED')).data.request.state).toBe('CANCELLED');
  });

  test('without a recorded wish the missing wish is named first, also while a question waits', async () => {
    const { requestId, requester } = await waiting();
    await ask(requestId);
    await refused(
      requestId,
      requester,
      () => close(requestId, 'HOMEOWNER_ASKED'),
      'HOMEOWNER_DID_NOT_ASK',
    );
  });

  test('a yes starts the count of the tries again; an open question is no try, however long it waits', async () => {
    const { requestId, requester } = await waiting();
    await contact(requestId);
    await ask(requestId);
    world.setNow(new Date(NOW.getTime() + 48 * HOUR));
    const few = () => close(requestId, 'HOMEOWNER_NOT_REACHED');
    await refused(requestId, requester, few, 'CONTACT_ATTEMPTS_TOO_FEW');
    await contact(requestId);
    // two tries would be enough now: the yes sets them back to none
    await yes(requestId, requester, await questionId(requestId, requester));
    await refused(requestId, requester, few, 'CONTACT_ATTEMPTS_TOO_FEW');
    await contact(requestId);
    world.setNow(new Date(NOW.getTime() + 96 * HOUR));
    await refused(requestId, requester, few, 'CONTACT_ATTEMPTS_TOO_FEW');
    await contact(requestId);
    expect((await few()).data.request.state).toBe('CANCELLED');
  });

  test('the first of two at the same moment stands: against a close, a cancellation and an assignment', async () => {
    const against = {
      // the close that an open question does not refuse by itself
      close: (requestId: string) => close(requestId, 'HOMEOWNER_NOT_REACHED'),
      cancel: (requestId: string, requester: string) => cancel(requestId, requester),
      assign: (requestId: string) => assign(requestId),
    };
    for (const [name, other] of Object.entries(against)) {
      const { requestId, requester } = await waiting();
      if (name === 'close') {
        await contact(requestId);
        world.setNow(new Date(NOW.getTime() + 48 * HOUR));
        await contact(requestId);
      } else await contact(requestId, 'ASKED_TO_CLOSE');
      await ask(requestId);
      const id = await questionId(requestId, requester);
      const [answered, moved] = await Promise.allSettled([
        yes(requestId, requester, id),
        other(requestId, requester),
      ]);
      const { state } = await world.loadRequest(requestId);
      expect(
        [answered, moved].some((one) => one.status === 'fulfilled'),
        name,
      ).toBe(true);
      const kept = (await attemptsOf(requestId)).some(
        (one) => one.outcome_code === 'APP_QUESTION_KEEP_LOOKING',
      );
      expect(kept, name).toBe(answered.status === 'fulfilled');
      expect(state !== 'MANUAL_DISPATCH', name).toBe(moved.status === 'fulfilled');
      // a close that did not see the yes never goes through beside it
      if (name === 'close')
        expect([answered, moved].map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    }
    // staff ask while a colleague closes because the homeowner asked: only one of the two happens
    const { requestId } = await waiting();
    await contact(requestId, 'ASKED_TO_CLOSE');
    const [asked, closed] = await Promise.allSettled([
      ask(requestId),
      close(requestId, 'HOMEOWNER_ASKED'),
    ]);
    expect([asked, closed].map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    const { state } = await world.loadRequest(requestId);
    expect(state).toBe(closed.status === 'fulfilled' ? 'CANCELLED' : 'MANUAL_DISPATCH');
    expect(
      (await attemptsOf(requestId)).some((one) => one.outcome_code === 'APP_QUESTION_ASKED'),
    ).toBe(asked.status === 'fulfilled');
  });

  test('a close that did not see the answer is refused, and after a cancellation the answer is', async () => {
    const { requestId, requester } = await waiting();
    await contact(requestId, 'ASKED_TO_CLOSE');
    await ask(requestId);
    const { version } = await world.loadRequest(requestId);
    const id = await questionId(requestId, requester);
    await yes(requestId, requester, id);
    await refused(
      requestId,
      requester,
      () => close(requestId, 'HOMEOWNER_ASKED', version),
      '',
      'VERSION_CONFLICT',
    );
    await ask(requestId);
    const next = await questionId(requestId, requester);
    await cancel(requestId, requester);
    expect(await read(requestId, requester)).not.toHaveProperty('question');
    await refused(
      requestId,
      requester,
      () => yes(requestId, requester, next),
      'REQUEST_NOT_MANUAL_DISPATCH',
    );
    // accepted as before, with the state it has now: the page must not say that it stays open
    expect(await yes(requestId, requester, id)).toMatchObject({
      outcome: 'unchanged',
      data: { request: { state: 'CANCELLED' } },
    });
  });

  test('malformed input is refused by name', async () => {
    const { requestId, requester } = await waiting();
    await ask(requestId);
    const id = await questionId(requestId, requester);
    for (const answer of ['CLOSE_IT', 'keep_looking', '', null]) {
      const error = await appRejection(yes(requestId, requester, id, answer));
      expect(error.details).toEqual({ fields: ['answer'] });
    }
    expect((await appRejection(yes(requestId, requester, 'nonsense'))).details).toEqual({
      fields: ['questionId'],
    });
  });
});
