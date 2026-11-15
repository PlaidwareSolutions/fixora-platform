import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import { matchCandidateRepository } from '../../infrastructure/repositories/match-candidate-repository.js';
import { HOMEOWNER_WINDOW, NOW, at } from './application.test-support.js';
import { SYSTEM_MATCHING } from './part-b.test-support.js';
import { countRows, fingerprint, proofWorld } from './proving.test-support.js';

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
type Expect = 'ok' | 'TypeError' | string;

const A_START = at('2026-11-12T10:00:00Z');
const A_END = at('2026-11-12T12:00:00Z');
const NOT_PERMITTED = 'FULFILLMENT_ACTOR_NOT_PERMITTED';
const INVALID_STATE = 'FULFILLMENT_INVALID_STATE_TRANSITION';

describe('FIX-FUL-005: every command against every actor kind (command layer)', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = proofWorld({ db, bare });
  const { inTx, user } = world;
  const print = fingerprint(db);
  const count = countRows(db);
  let app = undefined as unknown as ReturnType<typeof world.build>['app'];
  beforeAll(() => {
    app = world.build().app;
  });

  interface Ctx {
    readonly requestId: string;
    readonly requester: string;
    readonly offeredTech: { technicianId: string; userId: string };
    readonly otherTech: { technicianId: string; userId: string };
    readonly offerId?: string;
    readonly candidateId?: string;
    readonly appointmentId?: string;
  }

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

  const technicians = () => ({ offeredTech: world.technician(), otherTech: world.technician() });

  const offering = async (offers = true): Promise<Ctx> => {
    const t = technicians();
    const seeded = await world.seedOffering([t.offeredTech.technicianId], { offers });
    return {
      ...t,
      requestId: seeded.requestId,
      requester: seeded.requester,
      offerId: seeded.offers[0]?.id,
    } as Ctx;
  };
  const manual = async (): Promise<Ctx> => {
    const ctx = await offering();
    await inTx((tx) =>
      app.commands.escalateManualDispatch(tx, {
        actor: SYSTEM_MATCHING(),
        operationId: randomUUID(),
        requestId: ctx.requestId,
        reasonCode: 'TEST_ESCALATION',
      }),
    );
    return ctx;
  };
  const assigned = async (): Promise<Ctx> => {
    const t = technicians();
    const seeded = await world.seedAssigned(t.offeredTech.technicianId);
    return { ...t, requestId: seeded.requestId, requester: seeded.requester };
  };
  const scheduled = async (): Promise<Ctx> => {
    const ctx = await assigned();
    const result = await inTx((tx) =>
      app.commands.scheduleAppointment(tx, {
        actor: user(ctx.offeredTech.userId),
        operationId: randomUUID(),
        requestId: ctx.requestId,
        windowStartsAt: A_START,
        windowEndsAt: A_END,
      }),
    );
    return { ...ctx, appointmentId: result.data.appointment.id };
  };
  const created = async (): Promise<Ctx> => {
    const t = technicians();
    const requester = randomUUID();
    const made = await inTx((tx) =>
      app.commands.createServiceRequest(tx, {
        actor: user(requester),
        operationId: randomUUID(),
        propertyId: randomUUID(),
        diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
        urgency: 'STANDARD',
        windows: [HOMEOWNER_WINDOW],
        postalCode: '77406',
        scope: { geography: {} },
      }),
    );
    return { ...t, requestId: made.aggregateId, requester };
  };
  const matching = async (): Promise<Ctx> => {
    const ctx = await created();
    await inTx((tx) =>
      app.commands.startMatching(tx, {
        actor: SYSTEM_MATCHING(),
        operationId: randomUUID(),
        requestId: ctx.requestId,
      }),
    );
    world.poolCandidates.length = 0;
    world.poolCandidates.push(ctx.offeredTech.technicianId);
    return ctx;
  };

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
            windows: [HOMEOWNER_WINDOW],
            postalCode: '77406',
            scope: { geography: {} },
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
            reasonCode: 'TEST_ESCALATION',
          }),
        ),
      expect: USERS_AND_MATCHING,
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
        requester: 'ok',
        otherHomeowner: 'ok',
        otherTech: 'ok',
        noRowUser: 'ok',
        staff: 'ok',
        offeredTech: NOT_PERMITTED,
      },
      otherwise: 'TypeError',
    },
    {
      command: 'withdrawAdmission',
      make: async () => {
        const ctx = await offering();
        const candidate = (
          await inTx((tx) => matchCandidateRepository.listCandidates(tx, ctx.requestId))
        )[0];
        return { ...ctx, candidateId: candidate?.id };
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
          ...(side === 'HOMEOWNER'
            ? { offeredTech: NOT_PERMITTED }
            : { requester: NOT_PERMITTED }),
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
          ...(side === 'HOMEOWNER'
            ? { offeredTech: NOT_PERMITTED }
            : { requester: NOT_PERMITTED }),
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
        inTx((tx) =>
          app.commands.updateOperationalLocation(tx, { actor, operationId: op() }),
        ),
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
      if (error instanceof TypeError) return 'TypeError';
      const code = (error as { code?: unknown }).code;
      return typeof code === 'string' ? code : `UNKNOWN:${String(error)}`;
    }
  }

  const executed = { ok: 0, refused: 0 };
  for (const row of ROWS) {
    test(`${row.command}: ${KINDS.length} actor kinds`, async () => {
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
