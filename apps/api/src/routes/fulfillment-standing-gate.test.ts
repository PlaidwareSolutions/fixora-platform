import { randomUUID } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import type { ApiRequest } from '../http/router.js';
import { stubFulfillmentRoutes } from '../test-support/domains.js';
import { fulfillmentRoutes } from './fulfillment.js';

/**
 * FIX-FUL-008 (founder round 17, GAP-1; review m1): the standing proof the four technician visit
 * routes take before the organization is named, pinned on its own over counting stubs. The caller's
 * own live assignment is proved first (`appointmentAssignee`), then the row must be ACTIVE; a row that
 * is not is the one `FULFILLMENT_ACTOR_NOT_PERMITTED`, and an unreadable Supply source is the typed,
 * retryable `FULFILLMENT_PORT_UNAVAILABLE`, never a pass and never an untyped error. No organization is
 * named (no contractor read) unless the proof passed.
 */
const USER = randomUUID();
const APPOINTMENT = randomUUID();
const TECHNICIAN = randomUUID();
const OPERATIONS = [
  'rescheduleAppointmentAsTechnician',
  'cancelAppointmentAsTechnician',
  'markTechnicianEnRoute',
  'markTechnicianArrived',
] as const;

function gate(operationId: string, active: () => Promise<readonly string[]>) {
  const calls = { contractor: 0 };
  const base = stubFulfillmentRoutes();
  const routes = fulfillmentRoutes({
    ...base,
    application: {
      ...base.application,
      queries: {
        ...base.application.queries,
        appointmentAssignee: () => Promise.resolve(TECHNICIAN),
      },
    },
    contractorOfTechnician: () => {
      calls.contractor += 1;
      return Promise.resolve(randomUUID());
    },
    workOfRequests: () => Promise.resolve([]),
    activeTechnicianIdsOfUser: active,
  });
  const route = routes.find((r) => r.operationId === operationId);
  const organization = route?.access?.organization;
  if (organization === undefined) throw new Error(`${operationId} declares no organization`);
  const request = {
    params: { appointmentId: APPOINTMENT },
    actor: { kind: 'user', id: USER },
  } as unknown as ApiRequest;
  return { calls, run: () => organization(request) };
}

describe('FIX-FUL-008 GAP-1: the visit routes take the brief standing proof first', () => {
  test.each(OPERATIONS)(
    '%s: an ACTIVE assignee is authorised in its row contractor',
    async (op) => {
      const { calls, run } = gate(op, () => Promise.resolve([TECHNICIAN]));
      expect(await run()).toBeTypeOf('string');
      expect(calls.contractor).toBe(1);
    },
  );

  test.each(OPERATIONS)(
    '%s: a non-ACTIVE assignee meets the one refusal; no organization is named',
    async (op) => {
      const { calls, run } = gate(op, () => Promise.resolve([randomUUID()]));
      await expect(run()).rejects.toMatchObject({ code: 'FULFILLMENT_ACTOR_NOT_PERMITTED' });
      expect(calls.contractor).toBe(0);
    },
  );

  test.each(OPERATIONS)(
    '%s: Supply unreadable is the typed retryable port error, never a pass',
    async (op) => {
      const { calls, run } = gate(op, () => Promise.reject(new Error('supply down')));
      await expect(run()).rejects.toMatchObject({ code: 'FULFILLMENT_PORT_UNAVAILABLE' });
      expect(calls.contractor).toBe(0);
    },
  );
});
