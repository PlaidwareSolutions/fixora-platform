import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { systemActorId } from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import { matchCandidateRepository } from '../../infrastructure/repositories/match-candidate-repository.js';
import { NO_WORK, NOW, at, BOOKED_BLOCKS, FIXTURE_REGION } from './application.test-support.js';
import { SYSTEM_MATCHING } from './part-b.test-support.js';
import {
  A_END,
  A_START,
  type Ctx,
  countRows,
  createFixtures,
  fingerprint,
  proofWorld,
} from './proving.test-support.js';

/**
 * FIX-FUL-005 (plan D-2, section 3.2): every Fulfillment command against every actor kind, at the
 * command layer, on a real PostgreSQL. The route layer (the role and the resource grant) is the HTTP
 * matrix's (`apps/api`); THIS layer is the command's own rule: which actor SHAPES it accepts (a user,
 * the registered matching job, the registered expiry job, a removal consumer) and, where the command
 * owns one, the resource rule (the requester, the offered technician, the assigned technician, no
 * self-dispatch). A cell is `ok` (the command ran and changed something, or reached its own state
 * rule), or a refusal that must leave the request's fingerprint unchanged (plan D-4).
 *
 * Each cell has a FRESH request, so an `ok` cell cannot disturb a later one.
 */
type Kind =
  | 'requester'
  | 'otherHomeowner'
  | 'offeredTech'
  | 'otherTech'
  | 'noRowUser'
  | 'staff'
  | 'matchingJob'
  | 'expiryJob'
  | 'consumer'
  | 'unregisteredSystem'
  | 'malformed';

const KINDS: readonly Kind[] = [
  'requester',
  'otherHomeowner',
  'offeredTech',
  'otherTech',
  'noRowUser',
  'staff',
  'matchingJob',
  'expiryJob',
  'consumer',
  'unregisteredSystem',
  'malformed',
];

/** `ok`, a stable error code, or `TypeError` (a refused actor shape: a programming error, never a business outcome). */
type Expect = string;

const NOT_PERMITTED = 'FULFILLMENT_ACTOR_NOT_PERMITTED';
const INVALID_STATE = 'FULFILLMENT_INVALID_STATE_TRANSITION';

describe('FIX-FUL-005: every command against every actor kind (command layer)', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = proofWorld({ db, bare, readOutbox: readOutboxEvents });
  const { inTx, user } = world;
  const print = fingerprint(db, readOutboxEvents);
  const count = countRows(db);
  let app = undefined as unknown as ReturnType<typeof world.build>['app'];
  beforeAll(() => {
    app = world.build().app;
  });

  const actorOf = (kind: Kind, ctx: Ctx): unknown => {
    switch (kind) {
      case 'requester':
        return user(ctx.requester);
      case 'otherHomeowner':
        return user(randomUUID());
      case 'offeredTech':
        return user(ctx.offeredTech.userId);
      case 'otherTech':
        return user(ctx.otherTech.userId);
      case 'noRowUser':
        return user(randomUUID());
      case 'staff':
        return user(randomUUID());
      case 'matchingJob':
        return SYSTEM_MATCHING();
      case 'expiryJob':
        return { type: 'system', id: systemActorId('fulfillment.offer-expiry-job') };
      case 'consumer':
        return { type: 'system', id: systemActorId('fulfillment.technician-suspended') };
      case 'unregisteredSystem':
        return { type: 'system', id: randomUUID() };
      case 'malformed':
        return { type: 'user', userId: 'not-a-uuid', role: 'platform_admin' };
    }
  };

  const { offering, manual, assigned, scheduled, created, matching } = createFixtures(
    world,
    () => app,
  );

  /** What a command's own layer lets each actor kind do. Anything not listed is refused as `otherwise`. */
  interface Row {
    readonly command: string;
    readonly make: () => Promise<Ctx>;
    readonly run: (ctx: Ctx, actor: unknown) => Promise<unknown>;
    readonly expect: Partial<Record<Kind, Expect>>;
    readonly otherwise: Expect;
    /** The command creates a request of its own: its cells compare the table's row count, not one request. */
    readonly creates?: boolean;
  }

  const op = () => randomUUID();
  const ALL_USERS: Partial<Record<Kind, Expect>> = {
    requester: 'ok',
    otherHomeowner: 'ok',
    offeredTech: 'ok',
    otherTech: 'ok',
    noRowUser: 'ok',
    staff: 'ok',
  };
  const USERS_AND_MATCHING: Partial<Record<Kind, Expect>> = { ...ALL_USERS, matchingJob: 'ok' };

  const ROWS: readonly Row[] = [
    // ---- routed through a staff or property permission: the command accepts a user or the job ------
    {
      command: 'createServiceRequest',
      make: async () => ({ ...(await created()) }),
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.createServiceRequest(tx, {
            actor,
            operationId: op(),
            propertyId: randomUUID(),
            diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
            urgency: 'STANDARD',
            windows: BOOKED_BLOCKS,
            postalCode: '77406',
            scope: { geography: {} },
            serviceRegionId: FIXTURE_REGION,
          }),
        ),
      expect: ALL_USERS,
      otherwise: 'TypeError',
      creates: true,
    },
    {
      command: 'startMatching',
      make: created,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.startMatching(tx, { actor, operationId: op(), requestId: ctx.requestId }),
        ),
      expect: USERS_AND_MATCHING,
      otherwise: 'TypeError',
    },
    {
      command: 'generateMatchCandidates',
      make: matching,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.generateMatchCandidates(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
          }),
        ),
      expect: USERS_AND_MATCHING,
      otherwise: 'TypeError',
    },
    {
      command: 'offerJob',
      make: () => offering(false),
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.offerJob(tx, { actor, operationId: op(), requestId: ctx.requestId }),
        ),
      expect: USERS_AND_MATCHING,
      otherwise: 'TypeError',
    },
    {
      command: 'escalateManualDispatch',
      make: offering,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.escalateManualDispatch(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
            reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
          }),
        ),
      // G-FUL-002-2: it withdraws the offers of the person's own job
      expect: { ...USERS_AND_MATCHING, requester: NOT_PERMITTED },
      otherwise: 'TypeError',
    },
    {
      command: 'withdrawJobOffer',
      make: offering,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.withdrawJobOffer(tx, {
            actor,
            operationId: op(),
            offerId: ctx.offerId ?? '',
            reasonCode: 'TEST_WITHDRAWAL',
          }),
        ),
      expect: USERS_AND_MATCHING,
      otherwise: 'TypeError',
    },
    // ---- the command's own resource rule ---------------------------------------------------------
    {
      command: 'cancelServiceRequest',
      make: created,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.cancelServiceRequest(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
            reasonCode: 'NO_LONGER_NEEDED',
            readWork: NO_WORK,
          }),
        ),
      expect: {
        requester: 'ok',
        otherHomeowner: NOT_PERMITTED,
        offeredTech: NOT_PERMITTED,
        otherTech: NOT_PERMITTED,
        noRowUser: NOT_PERMITTED,
        staff: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
    {
      command: 'acceptJobOffer',
      make: offering,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.acceptJobOffer(tx, {
            actor,
            operationId: op(),
            offerId: ctx.offerId ?? '',
          }),
        ),
      expect: {
        offeredTech: 'ok',
        requester: NOT_PERMITTED,
        otherHomeowner: NOT_PERMITTED,
        otherTech: NOT_PERMITTED,
        noRowUser: NOT_PERMITTED,
        staff: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
    {
      command: 'declineJobOffer',
      make: offering,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.declineJobOffer(tx, {
            actor,
            operationId: op(),
            offerId: ctx.offerId ?? '',
          }),
        ),
      expect: {
        offeredTech: 'ok',
        requester: NOT_PERMITTED,
        otherHomeowner: NOT_PERMITTED,
        otherTech: NOT_PERMITTED,
        noRowUser: NOT_PERMITTED,
        staff: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
    {
      command: 'expireJobOffer',
      make: async () => {
        const ctx = await offering();
        world.setNow(new Date(NOW.getTime() + 3 * 3_600_000));
        return ctx;
      },
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.expireJobOffer(tx, {
            actor,
            operationId: op(),
            offerId: ctx.offerId ?? '',
          }),
        ),
      expect: { expiryJob: 'ok' },
      otherwise: 'TypeError',
    },
    {
      command: 'assignTechnician',
      make: manual,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.assignTechnician(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
            assigneeTechnicianId: ctx.offeredTech.technicianId,
          }),
        ),
      // a user is the actor of the audited script; the route's staff key is the HTTP matrix's. The
      // command's own rule: nobody dispatches themself (OD-SEC-H-S1-01)
      expect: {
        requester: NOT_PERMITTED,
        otherHomeowner: 'ok',
        otherTech: 'ok',
        noRowUser: 'ok',
        staff: 'ok',
        offeredTech: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
    {
      // G-FUL-002-2: a member of the technician's company, with or without a technician row, is not independent
      command: 'assignTechnician (a technician of the same company)',
      make: async () => {
        const ctx = await manual();
        const company = world.companyOf(ctx.offeredTech.technicianId);
        world.parties.companyOf.set(ctx.otherTech.technicianId, company);
        world.parties.companiesOf.set(ctx.requester, [company]);
        return ctx;
      },
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.assignTechnician(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
            assigneeTechnicianId: ctx.offeredTech.technicianId,
          }),
        ),
      expect: {
        requester: NOT_PERMITTED,
        otherHomeowner: 'ok',
        otherTech: NOT_PERMITTED,
        noRowUser: 'ok',
        staff: 'ok',
        offeredTech: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
    {
      // FIX-FUL-008 (GAP-2): any user may be the audited script's actor at the command layer; the
      // route's staff key, factors and recent sign-in are the HTTP matrix's
      command: 'takeOverServiceRequest',
      make: scheduled,
      run: async (ctx, actor) => {
        const version = (await world.loadRequest(ctx.requestId)).version;
        return inTx((tx) =>
          app.commands.takeOverServiceRequest(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
            expectedVersion: version,
            reasonCode: 'CUSTOMER_REQUEST',
          }),
        );
      },
      expect: { ...ALL_USERS, requester: NOT_PERMITTED, offeredTech: NOT_PERMITTED },
      otherwise: 'TypeError',
    },
    {
      // G-FUL-002-1, Q7a: the same rule for a note about a try to reach the homeowner
      command: 'recordHomeownerContact',
      make: manual,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.recordHomeownerContact(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
            channel: 'PHONE',
            outcome: 'NOT_REACHED',
          }),
        ),
      // no technician was ever on this job, so an offered one has no tie; the requester has
      expect: { ...ALL_USERS, requester: NOT_PERMITTED },
      otherwise: 'TypeError',
    },
    {
      command: 'closeServiceRequestBeforeWork',
      make: async () => {
        const ctx = await manual();
        await inTx((tx) =>
          app.commands.recordHomeownerContact(tx, {
            actor: user(randomUUID()),
            operationId: op(),
            requestId: ctx.requestId,
            channel: 'PHONE',
            outcome: 'ASKED_TO_CLOSE',
          }),
        );
        return ctx;
      },
      run: async (ctx, actor) => {
        const version = (await world.loadRequest(ctx.requestId)).version;
        return inTx((tx) =>
          app.commands.closeServiceRequestBeforeWork(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
            expectedVersion: version,
            reasonCode: 'HOMEOWNER_ASKED',
            readWork: () => Promise.resolve([]),
          }),
        );
      },
      expect: { ...ALL_USERS, requester: NOT_PERMITTED },
      otherwise: 'TypeError',
    },
    {
      // G-ID-009-4: the question follows the rule of a recorded try
      command: 'askHomeowner',
      make: manual,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.askHomeowner(tx, { actor, operationId: op(), requestId: ctx.requestId }),
        ),
      expect: { ...ALL_USERS, requester: NOT_PERMITTED },
      otherwise: 'TypeError',
    },
    {
      // G-ID-009-4: the answer is the requester's own and nobody else's
      command: 'answerHomeownerQuestion',
      make: async () => {
        const ctx = await manual();
        await inTx((tx) =>
          app.commands.askHomeowner(tx, {
            actor: user(randomUUID()),
            operationId: op(),
            requestId: ctx.requestId,
          }),
        );
        return ctx;
      },
      run: async (ctx, actor) => {
        const { question } = await app.queries.getServiceRequest(ctx.requestId, {
          userId: ctx.requester,
          mayCancel: true,
          readWork: NO_WORK,
        });
        return inTx((tx) =>
          app.commands.answerHomeownerQuestion(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
            questionId: question?.question_id ?? '',
            answer: 'KEEP_LOOKING',
          }),
        );
      },
      expect: {
        requester: 'ok',
        otherHomeowner: NOT_PERMITTED,
        offeredTech: NOT_PERMITTED,
        otherTech: NOT_PERMITTED,
        noRowUser: NOT_PERMITTED,
        staff: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
    {
      // G-FUL-002-1 step 1: the command itself refuses a person with a tie to the job
      command: 'endVisitUnderWay',
      make: async () => {
        const ctx = await scheduled();
        await inTx((tx) =>
          app.commands.markTechnicianEnRoute(tx, {
            actor: user(ctx.offeredTech.userId),
            operationId: randomUUID(),
            appointmentId: ctx.appointmentId ?? '',
          }),
        );
        return ctx;
      },
      run: async (ctx, actor) => {
        const version = (await world.loadRequest(ctx.requestId)).version;
        return inTx((tx) =>
          app.commands.endVisitUnderWay(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
            expectedVersion: version,
            nextStep: 'REPLACE',
            reasonCode: 'CUSTOMER_REQUEST',
            readWork: () => Promise.resolve([]),
          }),
        );
      },
      expect: { ...ALL_USERS, requester: NOT_PERMITTED, offeredTech: NOT_PERMITTED },
      otherwise: 'TypeError',
    },
    {
      command: 'withdrawAdmission',
      make: async () => {
        const ctx = await offering();
        const candidate = (
          await inTx((tx) => matchCandidateRepository.listCandidates(tx, ctx.requestId))
        )[0];
        return candidate === undefined ? ctx : { ...ctx, candidateId: candidate.id };
      },
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.withdrawAdmission(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
            candidateId: ctx.candidateId ?? '',
            reasonCode: 'TEST_WITHDRAWAL',
          }),
        ),
      expect: { ...USERS_AND_MATCHING, consumer: 'ok' },
      otherwise: 'TypeError',
    },
    {
      command: 'scheduleAppointment',
      make: assigned,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.scheduleAppointment(tx, {
            actor,
            operationId: op(),
            requestId: ctx.requestId,
            windowStartsAt: A_START,
            windowEndsAt: A_END,
          }),
        ),
      expect: {
        offeredTech: 'ok',
        requester: NOT_PERMITTED,
        otherHomeowner: NOT_PERMITTED,
        otherTech: NOT_PERMITTED,
        noRowUser: NOT_PERMITTED,
        staff: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
    ...(['HOMEOWNER', 'TECHNICIAN'] as const).flatMap((side): Row[] => [
      {
        command: `rescheduleAppointment (${side} side)`,
        make: scheduled,
        run: (ctx, actor) =>
          inTx((tx) =>
            app.commands.rescheduleAppointment(tx, {
              actor,
              operationId: op(),
              appointmentId: ctx.appointmentId ?? '',
              side,
              windowStartsAt: at('2026-11-12T13:00:00Z'),
              windowEndsAt: at('2026-11-12T15:00:00Z'),
            }),
          ),
        expect: {
          [side === 'HOMEOWNER' ? 'requester' : 'offeredTech']: 'ok',
          ...(side === 'HOMEOWNER' ? { offeredTech: NOT_PERMITTED } : { requester: NOT_PERMITTED }),
          otherHomeowner: NOT_PERMITTED,
          otherTech: NOT_PERMITTED,
          noRowUser: NOT_PERMITTED,
          staff: NOT_PERMITTED,
        },
        otherwise: 'TypeError',
      },
      {
        command: `cancelAppointment (${side} side)`,
        make: scheduled,
        run: (ctx, actor) =>
          inTx((tx) =>
            app.commands.cancelAppointment(tx, {
              actor,
              operationId: op(),
              appointmentId: ctx.appointmentId ?? '',
              side,
              reasonCode: 'OTHER',
            }),
          ),
        expect: {
          [side === 'HOMEOWNER' ? 'requester' : 'offeredTech']: 'ok',
          ...(side === 'HOMEOWNER' ? { offeredTech: NOT_PERMITTED } : { requester: NOT_PERMITTED }),
          otherHomeowner: NOT_PERMITTED,
          otherTech: NOT_PERMITTED,
          noRowUser: NOT_PERMITTED,
          staff: NOT_PERMITTED,
        },
        otherwise: 'TypeError',
      },
    ]),
    {
      command: 'confirmAppointment (already confirmed at scheduling)',
      make: scheduled,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.confirmAppointment(tx, {
            actor,
            operationId: op(),
            appointmentId: ctx.appointmentId ?? '',
          }),
        ),
      // the assigned technician reaches the state rule; everyone else is refused at the actor rule
      expect: {
        offeredTech: INVALID_STATE,
        requester: NOT_PERMITTED,
        otherHomeowner: NOT_PERMITTED,
        otherTech: NOT_PERMITTED,
        noRowUser: NOT_PERMITTED,
        staff: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
    {
      command: 'markTechnicianEnRoute',
      make: scheduled,
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.markTechnicianEnRoute(tx, {
            actor,
            operationId: op(),
            appointmentId: ctx.appointmentId ?? '',
          }),
        ),
      expect: {
        offeredTech: 'ok',
        requester: NOT_PERMITTED,
        otherHomeowner: NOT_PERMITTED,
        otherTech: NOT_PERMITTED,
        noRowUser: NOT_PERMITTED,
        staff: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
    {
      command: 'markTechnicianArrived',
      make: async () => {
        const ctx = await scheduled();
        await inTx((tx) =>
          app.commands.markTechnicianEnRoute(tx, {
            actor: user(ctx.offeredTech.userId),
            operationId: randomUUID(),
            appointmentId: ctx.appointmentId ?? '',
          }),
        );
        return ctx;
      },
      run: (ctx, actor) =>
        inTx((tx) =>
          app.commands.markTechnicianArrived(tx, {
            actor,
            operationId: op(),
            appointmentId: ctx.appointmentId ?? '',
          }),
        ),
      expect: {
        offeredTech: 'ok',
        requester: NOT_PERMITTED,
        otherHomeowner: NOT_PERMITTED,
        otherTech: NOT_PERMITTED,
        noRowUser: NOT_PERMITTED,
        staff: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
    {
      command: 'updateOperationalLocation (always refused until OD-W4-05)',
      make: assigned,
      run: (_ctx, actor) =>
        inTx((tx) => app.commands.updateOperationalLocation(tx, { actor, operationId: op() })),
      // a technician reaches the standing refusal; a user with no technician row is refused earlier
      expect: {
        offeredTech: 'FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED',
        otherTech: 'FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED',
        requester: NOT_PERMITTED,
        otherHomeowner: NOT_PERMITTED,
        noRowUser: NOT_PERMITTED,
        staff: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
  ];

  async function outcome(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
      return 'ok';
    } catch (error) {
      // the refused actor SHAPE, by its message: not any throw (a crash elsewhere must not pass as a refusal)
      if (error instanceof TypeError) {
        return error.message.includes('actor must be') ? 'TypeError' : `TypeError:${error.message}`;
      }
      const code = (error as { code?: unknown }).code;
      return typeof code === 'string' ? code : `UNKNOWN:${String(error)}`;
    }
  }

  /** Commands with no row, by name and reason: none today; a command added without a row fails the guard. */
  const NAMED_NO_ROW: readonly string[] = [];
  test('the command inventory: every command of the application has a row, and every row names a command', () => {
    const rowCommands = [...new Set(ROWS.map((row) => row.command.split(' ')[0] ?? ''))];
    expect(Object.keys(app.commands).sort()).toEqual([...rowCommands, ...NAMED_NO_ROW].sort());
  });

  const executed = { ok: 0, refused: 0 };
  for (const row of ROWS) {
    test(`${row.command}: ${String(KINDS.length)} actor kinds`, async () => {
      for (const kind of KINDS) {
        world.resetClock();
        const ctx = await row.make();
        const wanted = row.expect[kind] ?? row.otherwise;
        const mark = async () =>
          row.creates === true
            ? String(await count('SELECT count(*) AS n FROM fulfillment.service_requests'))
            : await print(ctx.requestId);
        const before = await mark();
        const got = await outcome(row.run(ctx, actorOf(kind, ctx)));
        world.resetClock();
        expect(`${row.command} / ${kind}: ${got}`).toBe(`${row.command} / ${kind}: ${wanted}`);
        if (wanted === 'ok') {
          executed.ok += 1;
          expect(await mark()).not.toBe(before);
        } else {
          executed.refused += 1;
          // a refusal writes nothing, whichever rule refused it
          expect(await mark()).toBe(before);
        }
      }
    });
  }

  test('the matrix ran every cell and the allow and deny cells both exist', () => {
    // ROWS x KINDS, one cell each; a command or an actor kind cannot be dropped without this changing
    expect(executed.ok + executed.refused).toBe(ROWS.length * KINDS.length);
    expect(executed.ok).toBeGreaterThan(30);
    expect(executed.refused).toBeGreaterThan(100);
  });
});
