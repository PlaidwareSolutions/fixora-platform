import { randomUUID } from 'node:crypto';

import { PROVISIONAL_CLOSE_REASONS } from '@fixora/domain-service-execution/application';
import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type IdentityApi,
  type Principal,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * G-FUL-002-1, Q7a through the real pipeline, PostgreSQL and the compositions of Production: the rule
 * for an unreached homeowner is a version of the real Trust & Risk and no placeholder is accepted, the
 * work orders are real. The numbers (2 tries, 24 hours) are test data. The rules of the commands
 * themselves are proven in Fulfillment's `close-before-work.integration.test.ts`.
 */
const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  'not-recent': {
    authenticatedAt: minutesAgo(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutesAgo(30),
  },
} as const;
const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
const PRICE = { total: usd(12550), lines: [{ kind: 'LABOR', amount: usd(12550) }] };
const HOUR = 60 * 60 * 1000;
const POLICY = 'fulfillment.unreached-homeowner';
const RULE = {
  minimumAttempts: 2,
  minimumMinutesBetween: 30,
  minimumHoursSinceFirst: 24,
  placeholder: false,
};
const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d2f' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e40' };
const REFUSED = 'FULFILLMENT_PRECONDITION_NOT_MET';

interface Job {
  readonly requestId: string;
  readonly technician: Person;
  readonly workOrderId: string;
}

describe(
  'Q7a: staff close a job before its work starts, as Production composes it',
  {
    timeout: 120_000,
  },
  () => {
    let api: IdentityApi | undefined;
    const a = (): IdentityApi => {
      if (api === undefined) throw new Error('api not started');
      return api;
    };
    let world: SupplyWorld;
    let staff: Person;
    let company: Company;
    let owner: { principal: Principal; userId: string; householdId: string };
    let propertyId = '';
    let ahead = 0;
    const sql = <R extends Record<string, unknown>>(
      text: string,
      params: readonly (string | null)[] = [],
    ) => world.sql<R>(text, params);
    const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        a().database.transaction(work),
      );

    beforeAll(async () => {
      api = await startIdentityApi({
        sessions: SESSIONS,
        declared: createDeclaredPolicies([
          {
            definition: technicianCompliancePolicy,
            contextSchema: technicianComplianceContextSchema,
          },
          ...FULFILLMENT_POLICY_DEFINITIONS,
        ]),
        fulfillmentReal: {
          clock: () => new Date(Date.now() + ahead),
          acceptPlaceholderValues: false,
        },
        serviceExecution: { closeReasons: PROVISIONAL_CLOSE_REASONS },
      });
      world = new SupplyWorld(a());
      await world.start();
      staff = world.reviewer;
      company = await world.company();
      owner = await homeowner(a());
      const property = await createPropertyCall(a(), owner.principal, owner.householdId);
      propertyId = String(property.data.property_id);
      await grantHousehold(a(), propertyId, owner.householdId);
    }, 180_000);
    afterAll(async () => {
      await api?.close();
    });

    /** Enters, checks, approves and activates one version of the rule; answers how to retire it. */
    async function activate(values: Record<string, unknown>): Promise<() => Promise<unknown>> {
      const risk = a().risk.commands;
      const reason = 'test data of the Q7a proof';
      const created = await inTx((tx) =>
        risk.createPolicyVersion(tx, {
          policyName: POLICY,
          scope: {},
          values,
          effectiveFrom: null,
          effectiveTo: null,
          actor: creator,
        }),
      );
      const versionId = created.policy_version_id;
      const validated = await inTx((tx) =>
        risk.validatePolicyVersion(tx, {
          versionId,
          expectedVersion: created.version,
          actor: creator,
        }),
      );
      const approved = await inTx((tx) =>
        risk.approvePolicyVersion(tx, {
          versionId,
          expectedVersion: validated.version,
          reason,
          environment: 'staging',
          approverIsSoleHolder: false,
          actor: approver,
        }),
      );
      const active = await inTx((tx) =>
        risk.activatePolicyVersion(tx, {
          environment: 'staging',
          versionId,
          expectedVersion: approved.version,
          reason,
          actor: approver,
        }),
      );
      return () =>
        inTx((tx) =>
          risk.retirePolicyVersion(tx, {
            versionId,
            expectedVersion: active.version,
            reason,
            actor: approver,
          }),
        );
    }

    const call = async (
      operationId: string,
      method: 'GET' | 'POST',
      path: string,
      principal: Principal,
      body?: unknown,
    ) =>
      a().call({
        operationId,
        method,
        path: `/api/v1${path}`,
        principal,
        ...(method === 'POST' ? { key: randomUUID(), body: body ?? {} } : {}),
      });
    type Answer = Awaited<ReturnType<typeof call>>;
    const done = (answer: Answer): Answer => {
      expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
      return answer;
    };
    const brief = (answer: Answer) => [
      answer.status,
      answer.code,
      (answer.body as { error?: { details?: { precondition?: unknown } } }).error?.details
        ?.precondition,
    ];

    /** An ARRIVED visit with its real, accepted work order; the scope is confirmed, no work started. */
    async function job(): Promise<Job> {
      const technician = await world.member(company.id, 'technician');
      const [technicianId, requestId, candidateId, assignmentId] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [technicianId, company.id, technician.userId],
      );
      await sql(
        `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'SCHEDULED')`,
        [requestId, owner.userId, propertyId, randomUUID()],
      );
      await sql(
        `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
        [candidateId, requestId, technicianId],
      );
      await sql(
        `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
        [assignmentId, candidateId, requestId, technicianId],
      );
      await sql(
        `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now(), now() + interval '2 hours', now(), now())`,
        [randomUUID(), requestId, assignmentId, technicianId],
      );
      const made = done(
        await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
          assignment_id: assignmentId,
        }),
      );
      const j = {
        requestId,
        technician,
        workOrderId: (made.data.work_order as { id: string }).id,
      };
      done(await move(j, 'acceptWorkOrder', '/accept'));
      done(
        await move(j, 'confirmScopeV2', '/scope/confirm/v2', {
          work_description: 'Clear the line.',
          price: PRICE,
        }),
      );
      return j;
    }
    const move = async (
      j: Job,
      operationId: string,
      path: string,
      body: Record<string, unknown> = {},
    ) => {
      const [row] = await sql<{ version: string }>(
        'SELECT version::text AS version FROM service.work_orders WHERE id = $1',
        [j.workOrderId],
      );
      return call(
        operationId,
        'POST',
        `/technician/work-orders/${j.workOrderId}${path}`,
        j.technician.principal,
        { expected_version: Number(row?.version), ...body },
      );
    };
    const request = async (requestId: string): Promise<{ state: string; version: number }> => {
      const [row] = await sql<{ state: string; version: string }>(
        'SELECT state, version::text AS version FROM fulfillment.service_requests WHERE id = $1',
        [requestId],
      );
      return { state: row?.state ?? '', version: Number(row?.version) };
    };
    /** The visit ends and the request waits for a person, as staff do it today. */
    const visitEnded = async (j: Job, seen?: boolean): Promise<Job> => {
      done(
        await call(
          'endVisitUnderWay',
          'POST',
          `/manage/service-requests/${j.requestId}/end-visit`,
          staff.principal,
          {
            expected_version: (await request(j.requestId)).version,
            next_step: 'REPLACE',
            reason_code: 'CUSTOMER_REQUEST',
            ...(seen === undefined ? {} : { work_started_seen: seen }),
          },
        ),
      );
      expect((await request(j.requestId)).state).toBe('MANUAL_DISPATCH');
      return j;
    };
    const contact = (
      j: Job,
      outcome = 'NOT_REACHED',
      who: Principal = staff.principal,
      channel = 'PHONE',
    ) =>
      call(
        'recordHomeownerContact',
        'POST',
        `/manage/service-requests/${j.requestId}/homeowner-contacts`,
        who,
        { channel, outcome },
      );
    const close = async (
      j: Job,
      reason_code = 'HOMEOWNER_NOT_REACHED',
      options: { readonly who?: Principal; readonly version?: number } = {},
    ) =>
      call(
        'closeServiceRequestBeforeWork',
        'POST',
        `/manage/service-requests/${j.requestId}/close-before-work`,
        options.who ?? staff.principal,
        {
          expected_version: options.version ?? (await request(j.requestId)).version,
          reason_code,
        },
      );

    /** Staff close the work order of the ended visit, from their list. */
    const closeOldWork = async (j: Job): Promise<void> => {
      const stranded = done(
        await call(
          'listEndedAssignmentWorkOrders',
          'GET',
          '/manage/ended-assignment-work-orders',
          staff.principal,
        ),
      );
      const row = (
        stranded.data.work_orders as {
          work_order_id: string;
          status: string;
          work_order_version: number;
        }[]
      ).find((each) => each.work_order_id === j.workOrderId);
      expect(row).toMatchObject({ status: 'CLOSABLE' });
      done(
        await call(
          'closeWorkOrderAfterAssignmentEnded',
          'POST',
          `/manage/work-orders/${j.workOrderId}/close-after-assignment-ended`,
          staff.principal,
          {
            expected_version: row?.work_order_version,
            reason_code: (stranded.data.reason_codes as string[])[0],
          },
        ),
      );
    };

    test('a homeowner who cannot be reached: nothing closes without a real rule, enough tries and the wait; then the job, its work order and the notice event are all settled', async () => {
      const j = await visitEnded(await job());
      try {
        expect(brief(await close(j))).toEqual([409, REFUSED, 'CONTACT_RULE_NOT_SET']);
        // a sample rule is no rule where Production's composition runs
        const retireSample = await activate({
          minimumAttempts: 1,
          minimumMinutesBetween: 30,
          minimumHoursSinceFirst: 0,
          placeholder: true,
        });
        done(await contact(j));
        expect(brief(await close(j))).toEqual([409, REFUSED, 'CONTACT_RULE_NOT_SET']);
        await retireSample();

        const retire = await activate(RULE);
        try {
          ahead = 25 * HOUR;
          expect(brief(await close(j))).toEqual([409, REFUSED, 'CONTACT_ATTEMPTS_TOO_FEW']);
          // the second try, too soon after the first, is written down and does not count
          ahead = 0;
          done(await contact(j));
          ahead = 25 * HOUR;
          expect(brief(await close(j))).toEqual([409, REFUSED, 'CONTACT_ATTEMPTS_TOO_FEW']);
          ahead = HOUR;
          const second = done(await contact(j, 'NOT_REACHED', staff.principal, 'EMAIL'));
          expect(second.data).toMatchObject({
            request: { state: 'MANUAL_DISPATCH' },
            homeowner_contacts: [
              { channel: 'PHONE', outcome: 'NOT_REACHED' },
              { channel: 'PHONE', outcome: 'NOT_REACHED' },
              { channel: 'EMAIL', outcome: 'NOT_REACHED' },
            ],
          });
          expect(brief(await close(j))).toEqual([409, REFUSED, 'CONTACT_ATTEMPTS_TOO_RECENT']);
          // staff read the tries on the job before they decide
          const read = done(
            await call(
              'getDispatchRequest',
              'GET',
              `/manage/service-requests/${j.requestId}`,
              staff.principal,
            ),
          );
          expect(JSON.stringify(read.data)).toContain('"channel":"EMAIL"');

          ahead = 25 * HOUR;
          const stale = await close(j, 'HOMEOWNER_NOT_REACHED', { version: 1 });
          expect(brief(stale).slice(0, 2)).toEqual([409, 'VERSION_CONFLICT']);
          const closed = done(await close(j));
          expect(closed.data).toMatchObject({ request: { state: 'CANCELLED' } });
        } finally {
          await retire();
        }
      } finally {
        ahead = 0;
      }
      expect((await request(j.requestId)).state).toBe('CANCELLED');
      const events = await sql<{ payload: Record<string, unknown> }>(
        `SELECT payload_json AS payload FROM platform.outbox_events
        WHERE event_type = 'fixora.marketplace_fulfillment.request_closed_before_work'
          AND aggregate_id = $1`,
        [j.requestId],
      );
      expect(events.map((e) => e.payload)).toEqual([
        expect.objectContaining({
          service_request_id: j.requestId,
          state: 'CANCELLED',
          reason_code: 'HOMEOWNER_NOT_REACHED',
        }),
      ]);

      // nothing is stranded: the work order of the ended visit is still on the staff list, and closes
      await closeOldWork(j);
    });

    test('G-ID-009-4: composed as in Production nobody can be asked in the app, as the words are not approved', async () => {
      const j = await visitEnded(await job());
      const before = await request(j.requestId);
      expect(
        brief(
          await call(
            'askHomeowner',
            'POST',
            `/manage/service-requests/${j.requestId}/homeowner-question`,
            staff.principal,
          ),
        ),
      ).toEqual([409, REFUSED, 'QUESTION_WORDING_NOT_SET']);
      expect(await request(j.requestId)).toEqual(before);
    });

    test('a homeowner who asked for it: only after that talk is recorded, and not after a later "go on"', async () => {
      const j = await visitEnded(await job());
      expect(brief(await close(j, 'HOMEOWNER_ASKED'))).toEqual([
        409,
        REFUSED,
        'HOMEOWNER_DID_NOT_ASK',
      ]);
      done(await contact(j, 'ASKED_TO_CLOSE'));
      done(await contact(j, 'WANTS_TO_GO_ON'));
      expect(brief(await close(j, 'HOMEOWNER_ASKED'))).toEqual([
        409,
        REFUSED,
        'HOMEOWNER_DID_NOT_ASK',
      ]);
      done(await contact(j, 'ASKED_TO_CLOSE'));
      done(await close(j, 'HOMEOWNER_ASKED'));
      // the homeowner reads the same truth
      const read = done(
        await call('getServiceRequest', 'GET', `/service-requests/${j.requestId}`, owner.principal),
      );
      expect(read.data).toMatchObject({
        state: 'CANCELLED',
        closed_by_staff: { reason_code: 'HOMEOWNER_ASKED' },
      });
    });

    test('a homeowner who cancels their own request is never told that Fixora closed it', async () => {
      const j = await visitEnded(await job());
      done(
        await call(
          'cancelServiceRequest',
          'POST',
          `/service-requests/${j.requestId}/cancel`,
          owner.principal,
          { reason_code: 'NO_LONGER_NEEDED' },
        ),
      );
      const read = done(
        await call('getServiceRequest', 'GET', `/service-requests/${j.requestId}`, owner.principal),
      );
      expect(read.data).toMatchObject({ state: 'CANCELLED' });
      expect(read.data).not.toHaveProperty('closed_by_staff');
    });

    test('the old work order is closed first: a job whose work never started still closes, one whose work started does not', async () => {
      const j = await visitEnded(await job());
      await closeOldWork(j);
      done(await contact(j, 'ASKED_TO_CLOSE'));
      done(await close(j, 'HOMEOWNER_ASKED'));
      expect((await request(j.requestId)).state).toBe('CANCELLED');

      const started = await job();
      done(await move(started, 'startWork', '/start'));
      await visitEnded(started, true);
      await closeOldWork(started);
      done(await contact(started, 'ASKED_TO_CLOSE'));
      expect(brief(await close(started, 'HOMEOWNER_ASKED'))).toEqual([
        409,
        REFUSED,
        'WORK_STARTED',
      ]);
    });

    test('a second round: another technician gets a new work order, the old one is closed, and the job can still be closed', async () => {
      const first = await visitEnded(await job());
      await closeOldWork(first);
      const next = await world.member(company.id, 'technician');
      const nextId = randomUUID();
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [nextId, company.id, next.userId],
      );
      const [candidateId, assignmentId] = [randomUUID(), randomUUID()];
      await sql(
        `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
        [candidateId, first.requestId, nextId],
      );
      await sql(
        `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
        [assignmentId, candidateId, first.requestId, nextId],
      );
      await sql(
        "UPDATE fulfillment.service_requests SET state = 'SCHEDULED', version = version + 1 WHERE id = $1",
        [first.requestId],
      );
      await sql(
        `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now(), now() + interval '2 hours', now(), now())`,
        [randomUUID(), first.requestId, assignmentId, nextId],
      );
      const made = done(
        await call('createWorkOrder', 'POST', '/manage/work-orders', staff.principal, {
          assignment_id: assignmentId,
        }),
      );
      const second = {
        requestId: first.requestId,
        technician: next,
        workOrderId: (made.data.work_order as { id: string }).id,
      };
      expect(second.workOrderId).not.toBe(first.workOrderId);
      await visitEnded(second);
      done(await contact(second, 'ASKED_TO_CLOSE'));
      done(await close(second, 'HOMEOWNER_ASKED'));
      expect((await request(second.requestId)).state).toBe('CANCELLED');
      await closeOldWork(second);
    });

    test('work that has started is never closed this way: before the visit ended and after', async () => {
      const j = await job();
      done(await move(j, 'startWork', '/start'));
      // a job with a technician does not wait for a person
      expect(brief(await contact(j))).toEqual([409, REFUSED, 'REQUEST_NOT_MANUAL_DISPATCH']);
      expect(brief(await close(j, 'HOMEOWNER_ASKED')).slice(0, 2)).toEqual([
        409,
        'FULFILLMENT_INVALID_STATE_TRANSITION',
      ]);
      await visitEnded(j, true);
      done(await contact(j, 'ASKED_TO_CLOSE'));
      const before = await request(j.requestId);
      expect(brief(await close(j, 'HOMEOWNER_ASKED'))).toEqual([409, REFUSED, 'WORK_STARTED']);
      expect(await request(j.requestId)).toEqual(before);
    });

    test('who may: no homeowner, no technician, no staff member with a tie; the close asks for a recent sign-in; a body off the contract is refused', async () => {
      const j = await visitEnded(await job());
      const ofCompany = await world.staffUser();
      await sql(
        'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2)',
        [company.id, ofCompany.userId],
      );
      const ofHome = await world.staffUser();
      await sql(
        "INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, 'member')",
        [owner.householdId, ofHome.userId],
      );
      done(await contact(j, 'ASKED_TO_CLOSE'));
      const before = await request(j.requestId);
      for (const who of [owner, j.technician, ofCompany, ofHome]) {
        expect((await contact(j, 'NOT_REACHED', who.principal)).status).toBe(403);
        expect((await close(j, 'HOMEOWNER_ASKED', { who: who.principal })).status).toBe(403);
      }
      const old = sessionAs(staff.principal, 'not-recent');
      expect(brief(await close(j, 'HOMEOWNER_ASKED', { who: old })).slice(0, 2)).toEqual([
        401,
        'AUTH_RECENT_SIGN_IN_REQUIRED',
      ]);
      const base = `/manage/service-requests/${j.requestId}`;
      for (const [operationId, path, body] of [
        [
          'recordHomeownerContact',
          '/homeowner-contacts',
          { channel: 'FAX', outcome: 'NOT_REACHED' },
        ],
        ['recordHomeownerContact', '/homeowner-contacts', { channel: 'PHONE', outcome: 'ANGRY' }],
        ['recordHomeownerContact', '/homeowner-contacts', { channel: 'PHONE' }],
        [
          'recordHomeownerContact',
          '/homeowner-contacts',
          { channel: 'PHONE', outcome: 'NOT_REACHED', note: 'free text' },
        ],
        [
          'closeServiceRequestBeforeWork',
          '/close-before-work',
          { expected_version: before.version, reason_code: 'CUSTOMER_REQUEST' },
        ],
        [
          'closeServiceRequestBeforeWork',
          '/close-before-work',
          { expected_version: before.version, reason_code: 'HOMEOWNER_ASKED', fee: 1 },
        ],
      ] as const) {
        const answer = await call(operationId, 'POST', `${base}${path}`, staff.principal, body);
        expect(brief(answer).slice(0, 2), JSON.stringify(body)).toEqual([
          400,
          'FULFILLMENT_REQUEST_INVALID',
        ]);
      }
      expect(await request(j.requestId)).toEqual(before);
      // a routine note needs no recent sign-in
      done(await contact(j, 'ASKED_TO_CLOSE', old));
      done(await close(j, 'HOMEOWNER_ASKED'));
    });
  },
);
