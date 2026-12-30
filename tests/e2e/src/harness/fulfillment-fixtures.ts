import { type TestPrincipal, mintPrincipal } from './control.js';
import { api, mintPlatformAdmin, registerFor } from './home-fixtures.js';
import { CONTROL_ORIGIN } from './ports.js';
import { activateFixturePolicy, data } from './supply-fixtures.js';

/**
 * Fixtures of the real-composition Fulfillment browser suites (FIX-TECH-003; the TECH-002 hand-off
 * F-1). The E2E API now serves the REAL Fulfillment routes; what no route creates yet is seeded by
 * the control server (`apps/api/src/test-support/e2e-fulfillment.ts`): one service request, its
 * technicians' Supply facts and one open offer per technician. Everything a test asserts on is read
 * back through the real routes or counted by `fulfillmentRows`. Fixture codes only, no founder value.
 */
export const FULFILLMENT_CREDENTIAL = 'FIXTURE_TRADE_LICENCE';

async function post(path: string, body?: unknown): Promise<Response> {
  const response = await fetch(`${CONTROL_ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`control ${path} answered ${String(response.status)}`);
  return response;
}

/** The FIXTURE eligibility-freshness version (the shape OD-W4-14 decided) and the compliance fixture. */
export async function activateFulfillmentPolicies(): Promise<void> {
  await activateFixturePolicy([FULFILLMENT_CREDENTIAL]);
  await post('/fulfillment/policy');
}

export interface SeededOffer {
  readonly offerId: string;
  readonly technician: TestPrincipal;
  readonly technicianId: string;
}

export interface SeededRequest {
  readonly requestId: string;
  readonly contractorId: string;
  readonly offers: readonly SeededOffer[];
}

/**
 * One company, one service request and an open offer for each of `count` technicians (each a
 * registered account in the company with the technician role and every Supply fact eligibility needs).
 */
export async function seedOffers(
  count: number,
  options: {
    readonly expiresInSeconds?: number;
    /** FIX-FUL-007: the registered homeowner who makes the request, and their property. */
    readonly requester?: TestPrincipal;
    readonly propertyId?: string;
    /** FIX-TECH-020: the request carries the fixture zone's service region (call `ensureFixtureZone` first). */
    readonly withRegion?: boolean;
    /** FIX-CON-009: the technicians join this existing company instead of a new one. */
    readonly contractorId?: string;
    /**
     * FIX-SVC-008 Part B (rulings 5 and 6): the request names this existing case, which must be a
     * case of `propertyId` (the control server refuses any other); absent keeps a random id.
     */
    readonly diagnosticCaseId?: string;
  } = {},
): Promise<SeededRequest> {
  const created =
    options.contractorId === undefined
      ? data<{ id: string }>(
          await api(await mintPlatformAdmin(), 'POST', '/manage/contractors', {
            legal_name: 'Fixture Plumbing LLC',
          }),
          201,
          'createContractor',
        )
      : { id: options.contractorId };
  const technicians: TestPrincipal[] = [];
  for (let i = 0; i < count; i += 1) {
    const technician = await mintPrincipal('homeowner');
    await registerFor(technician);
    technicians.push(technician);
  }
  const response = await post('/fulfillment/offers', {
    contractor_id: created.id,
    tokens: technicians.map((t) => t.token),
    credential_code: FULFILLMENT_CREDENTIAL,
    ...(options.expiresInSeconds === undefined
      ? {}
      : { expires_in_seconds: options.expiresInSeconds }),
    ...(options.requester === undefined ? {} : { requester_token: options.requester.token }),
    ...(options.propertyId === undefined ? {} : { property_id: options.propertyId }),
    ...(options.withRegion === true ? { with_region: true } : {}),
    ...(options.diagnosticCaseId === undefined
      ? {}
      : { diagnostic_case_id: options.diagnosticCaseId }),
  });
  const world = (await response.json()) as {
    request_id: string;
    offers: { offer_id: string; technician_id: string }[];
  };
  return {
    requestId: world.request_id,
    contractorId: created.id,
    offers: world.offers.map((offer, i) => {
      const technician = technicians[i];
      if (technician === undefined) throw new Error('the control server returned an extra offer');
      return { offerId: offer.offer_id, technicianId: offer.technician_id, technician };
    }),
  };
}

export interface FulfillmentRows {
  readonly assignments: number;
  /** FIX-VS-004 Part 2a: the assignments not ended. */
  readonly live_assignments: number;
  readonly offers: readonly { readonly id: string; readonly state: string }[];
  readonly request_state: string;
}

/** The assignment rows and offer states of a request, straight from the database (counts only). */
export async function fulfillmentRows(requestId: string): Promise<FulfillmentRows> {
  const response = await fetch(
    `${CONTROL_ORIGIN}/fulfillment/rows?request_id=${encodeURIComponent(requestId)}`,
  );
  if (!response.ok) throw new Error(`rows answered ${String(response.status)}`);
  return (await response.json()) as FulfillmentRows;
}

/** FIX-FUL-007: the FIXTURE scheduling version (OD-W4-04's shape), authored through Trust & Risk's commands. */
export async function activateSchedulingFixture(): Promise<void> {
  await post('/fulfillment/scheduling-policy');
}

/** FIX-FUL-007 review m7: retires that version (idempotent), for a spec's teardown. */
export async function retireSchedulingFixture(): Promise<void> {
  await post('/fulfillment/scheduling-policy/retire');
}

/**
 * FIX-TECH-012: a FIXTURE version of `service.completion-evidence` (test data, NOT OD-W5-08's list,
 * which is not supplied: one verified after-work photo), authored through Trust & Risk's commands.
 */
export async function activateCompletionFixture(): Promise<void> {
  await post('/service/completion-policy');
}

/** FIX-TECH-012: retires that version (idempotent), so no later spec inherits it. */
export async function retireCompletionFixture(): Promise<void> {
  await post('/service/completion-policy/retire');
}

export interface SeededVisit {
  readonly requestId: string;
  readonly appointmentId: string;
  readonly technician: TestPrincipal;
  /** FIX-FUL-008: the assignee's technician row, for a staff decision on it (suspend). */
  readonly technicianId: string;
}

/**
 * G-FUL-007-1: the days before a visit pass (a technician says "on the way" on the visit's own day). The
 * control server moves the visit in the store; the product has no switch for it.
 */
export async function visitDayHasCome(appointmentId: string): Promise<void> {
  await post('/fulfillment/visit-day', { appointment_id: appointmentId });
}

/**
 * FIX-FUL-007: a scheduled visit made through the REAL routes. The control server seeds only what no
 * route creates yet (the request, the technician's Supply facts and the offer, FIX-TECH-003); the
 * technician then accepts the offer and sets the visit time through the API (the screen for that is
 * FIX-TECH-020), inside the homeowner's window the assignment read returns. Then the visit's day comes,
 * unless the test wants it days ahead. Needs `activateFulfillmentPolicies` and `activateSchedulingFixture`.
 */
export async function seedVisit(
  options: {
    readonly requester?: TestPrincipal;
    readonly propertyId?: string;
    /** FIX-FUL-006 review m7: the request carries the fixture ZIP's service region (and so its zone). */
    readonly withRegion?: boolean;
    /** FIX-CON-009: the visit's technician joins this existing company instead of a new one. */
    readonly contractorId?: string;
    /** FIX-SVC-008 Part B: the request names this existing case of `propertyId`. */
    readonly diagnosticCaseId?: string;
    /** G-FUL-007-1: the visit stays days ahead. */
    readonly daysAhead?: boolean;
  } = {},
): Promise<SeededVisit> {
  const world = await seedOffers(1, options);
  const seeded = world.offers[0];
  if (seeded === undefined) throw new Error('no offer was seeded');
  const technician = seeded.technician;
  data(
    await api(technician, 'POST', `/technician/job-offers/${seeded.offerId}/accept`, {}),
    200,
    'acceptJobOffer',
  );
  const assignment = data<{ availability_windows: { starts_at: string; ends_at: string }[] }>(
    await api(technician, 'GET', `/technician/service-requests/${world.requestId}/assignment`),
    200,
    'getAssignment',
  );
  const window = assignment.availability_windows[0];
  if (window === undefined) throw new Error('the assignment carries no homeowner window');
  // a 120-minute arrival window (the fixture version's value) starting 30 minutes into the homeowner's
  const startsAt = new Date(Date.parse(window.starts_at) + 30 * 60_000);
  const endsAt = new Date(startsAt.getTime() + 120 * 60_000);
  const scheduled = data<{ appointment: { id: string } }>(
    await api(technician, 'POST', `/technician/service-requests/${world.requestId}/appointment`, {
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
    }),
    201,
    'scheduleAppointment',
  );
  if (options.daysAhead !== true) await visitDayHasCome(scheduled.appointment.id);
  return {
    requestId: world.requestId,
    appointmentId: scheduled.appointment.id,
    technician,
    technicianId: seeded.technicianId,
  };
}

/**
 * FIX-TECH-020: a staff-assigned job made through the REAL staff routes (no SQL): staff move the
 * seeded request to manual dispatch and assign the technician, so the assignment has no offer.
 */
export async function staffAssign(requestId: string, technicianId: string): Promise<void> {
  const staff = await mintPlatformAdmin();
  data(
    await api(staff, 'POST', `/manage/service-requests/${requestId}/escalate`, {
      reason_code: 'NO_ELIGIBLE_TECHNICIAN',
    }),
    200,
    'escalateManualDispatch',
  );
  data(
    await api(staff, 'POST', `/manage/service-requests/${requestId}/assign`, {
      assignee_technician_id: technicianId,
    }),
    200,
    'assignTechnician',
  );
}

/**
 * FIX-FUL-006: a trade created by staff through FIX-SUP-006's route (no SQL); an existing code is a
 * conflict, which is fine for an idempotent fixture.
 */
export async function ensureTrade(staff: TestPrincipal, tradeCode: string): Promise<void> {
  const answer = await api(staff, 'POST', '/manage/trades', { trade_code: tradeCode });
  if (answer.status !== 201 && answer.status !== 409) {
    throw new Error(`createTrade answered ${String(answer.status)}`);
  }
}

/**
 * FIX-VS-004 Part 2a (named stand-in): the Wave 3 onboarding OUTCOME for each registered principal in
 * the company (membership, the technician role, an `ACTIVE` technician, one `VERIFIED` credential of
 * the fixture compliance code). The onboarding itself is `vs-003-onboarding.spec.ts`'s proof; skill,
 * zone and availability are NOT seeded (the journey sets them through the real routes and screens).
 */
export async function seedActiveTechnicians(
  contractorId: string,
  principals: readonly TestPrincipal[],
): Promise<readonly string[]> {
  const response = await post('/fulfillment/technicians', {
    contractor_id: contractorId,
    tokens: principals.map((p) => p.token),
    credential_code: FULFILLMENT_CREDENTIAL,
  });
  const body = (await response.json()) as { technicians: { technician_id: string }[] };
  return body.technicians.map((t) => t.technician_id);
}

export type FulfillmentJob = 'match' | 'retry' | 'expire';

export interface JobRun {
  readonly job: string;
  readonly correlation_id: string;
  readonly result: { readonly outcome: string; readonly summary: Record<string, unknown> };
}

/**
 * FIX-VS-004 Part 2a (named stand-in for the worker's one-minute schedule): one run of a Fulfillment
 * job of `fixora-worker`, composed with automatic matching switched on, optionally `advanceMinutes`
 * later than the wall clock (an offer's two hours cannot pass in a browser run).
 */
export async function runFulfillmentJob(job: FulfillmentJob, advanceMinutes = 0): Promise<JobRun> {
  const response = await post('/fulfillment/jobs/run', { job, advance_minutes: advanceMinutes });
  return (await response.json()) as JobRun;
}

/** FIX-VS-004 Part 2a: the worker's Fulfillment consumers fed by the in-process dispatcher, or not. */
export async function setFulfillmentConsumers(on: boolean): Promise<void> {
  await post('/fulfillment/consumers', { on });
}

/**
 * FIX-VS-005 Part 2a: the worker's Service Execution consumers (`TECHNICIAN_ASSIGNED` creates the
 * work order, `TECHNICIAN_ARRIVED` records the visit on it) fed by the in-process dispatcher, or not.
 * Off by default, so every spec that creates its work order through the staff route is unchanged.
 */
export async function setServiceConsumers(on: boolean): Promise<void> {
  await post('/service/consumers', { on });
}
