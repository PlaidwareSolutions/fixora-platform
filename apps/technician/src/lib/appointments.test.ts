import type { ApiFailure, ApiResult, TechnicianAppointmentResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  APPOINTMENT_OPERATIONS,
  STATE_COPY,
  STATE_FALLBACK,
  allowedActionsOf,
  disclosureOf,
  loadAppointment,
  loadAppointments,
  stateCopy,
  toView,
} from './appointments';

// FIX-FUL-007: the contract now carries the server's words; a row states none unless a test says so
const row = (over: Record<string, unknown> = {}): TechnicianAppointmentResponse => ({
  id: 'a1',
  service_request_id: 'r1',
  state: 'SCHEDULED',
  window_starts_at: '2030-01-05T15:00:00Z',
  window_ends_at: '2030-01-05T17:00:00Z',
  version: 3,
  allowed_actions: [],
  ...over,
});

const ok = <T>(data: T): ApiResult<T> => ({
  ok: true,
  status: 200,
  data,
  replayed: false,
  correlationId: 'c',
});
const refusal = (status: number, code: string): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'ref-1',
  } satisfies ApiFailure,
});
function scripted(...answers: ApiResult<unknown>[]) {
  const seen: string[] = [];
  const queue = [...answers];
  return {
    seen,
    api: {
      call: (operation: string) => {
        seen.push(operation);
        return Promise.resolve(queue.shift());
      },
    } as never,
  };
}

describe('the appointment view model is a strict allowlist (FIX-TECH-004 D2)', () => {
  it('copies exactly the allowed fields, whatever else the answer carries', () => {
    const hostile = row({
      street_address: '1 Hostile St',
      phone: '555-0100',
      customer_name: 'Pat',
      price: 9,
    });
    const view = toView(hostile);
    expect(Object.keys(view).sort()).toEqual([
      'allowed',
      'disclosure',
      'endsAt',
      'id',
      'requestId',
      'startsAt',
      'state',
      'timeZone',
      'version',
    ]);
    expect(JSON.stringify(view)).not.toMatch(/Hostile|555-0100|Pat|"price"/);
    // FIX-TECH-020: the stated zone is read as an own short string, else none
    expect(view.timeZone).toBeNull();
    expect(toView(row({ time_zone: 'America/Chicago' })).timeZone).toBe('America/Chicago');
    expect(toView(row({ time_zone: 'x'.repeat(65) })).timeZone).toBeNull();
    expect(toView(row({ time_zone: 5 })).timeZone).toBeNull();
    expect(view.disclosure).toBeNull();
    expect(view.allowed).toEqual([]);
  });

  it('names exactly the two reads', () => {
    expect([...APPOINTMENT_OPERATIONS].sort()).toEqual([
      'getTechnicianAppointment',
      'listMyAppointments',
    ]);
  });
});

describe('the server allowance (OD-W4-10 fails closed)', () => {
  it('is empty unless the response states the exact words in an array', () => {
    expect(allowedActionsOf({})).toEqual([]);
    expect(allowedActionsOf({ allowed_actions: 'CANCEL' })).toEqual([]);
    expect(allowedActionsOf({ allowed_actions: { CANCEL: true } })).toEqual([]);
    expect(
      allowedActionsOf({ allowed_actions: ['cancel', 'DELETE', 7, null, '__proto__'] }),
    ).toEqual([]);
  });
  it('keeps only the two known words, once each', () => {
    expect(allowedActionsOf({ allowed_actions: ['CANCEL', 'RESCHEDULE', 'CANCEL', 'X'] })).toEqual([
      'CANCEL',
      'RESCHEDULE',
    ]);
  });
  it('never infers an allowance from the state', () => {
    for (const state of ['SCHEDULED', 'CONFIRMED', 'UNSCHEDULED', 'EN_ROUTE']) {
      expect(toView(row({ state })).allowed).toEqual([]);
    }
  });
});

describe('address and contact only when the response carries them (OD-W4-09 fails closed)', () => {
  it('is null when absent or when the section holds none of the three fields', () => {
    expect(disclosureOf({})).toBeNull();
    expect(disclosureOf({ customer_disclosure: null })).toBeNull();
    expect(disclosureOf({ customer_disclosure: 'x' })).toBeNull();
    expect(disclosureOf({ customer_disclosure: ['a'] })).toBeNull();
    expect(
      disclosureOf({ customer_disclosure: { street: '1 Hostile', email: 'a@b.c' } }),
    ).toBeNull();
  });
  it('takes only the three text fields, trimmed, and ignores every other key', () => {
    const d = disclosureOf({
      customer_disclosure: {
        address: ' 12 Elm St, Richmond ',
        contact_name: 'Pat',
        contact_phone: '555-0100',
        token: 'SECRET',
      },
    });
    expect(d).toEqual({
      address: '12 Elm St, Richmond',
      contactName: 'Pat',
      contactPhone: '555-0100',
    });
    expect(JSON.stringify(d)).not.toContain('SECRET');
  });
  it('drops non-text, empty and oversized values', () => {
    const d = disclosureOf({
      customer_disclosure: { address: 5, contact_name: '  ', contact_phone: 'x'.repeat(301) },
    });
    expect(d).toBeNull();
  });
  it('takes the longest address the contract allows, and nothing longer', () => {
    const of = (length: number) =>
      disclosureOf({ customer_disclosure: { address: 'x'.repeat(length) } })?.address?.length;
    expect([of(301), of(640), of(641)]).toEqual([301, 640, undefined]);
  });
  it('says that the address is unavailable only on the one word of the server, and an address wins', () => {
    const of = (more: Record<string, unknown>) => toView(row(more)).disclosureUnavailable;
    expect(of({ customer_disclosure_status: 'UNAVAILABLE' })).toBe(true);
    for (const word of [undefined, null, true, 'unavailable', 'OTHER']) {
      expect(of({ customer_disclosure_status: word }), String(word)).toBeUndefined();
    }
    expect(
      of({
        customer_disclosure: { address: '12 Elm St' },
        customer_disclosure_status: 'UNAVAILABLE',
      }),
    ).toBeUndefined();
  });
  it('a value is read as an own property only (no prototype reads)', () => {
    const inherited = Object.create({ address: 'inherited' }) as Record<string, unknown>;
    expect(disclosureOf({ customer_disclosure: inherited })).toBeNull();
  });
  it('a response with a customer section reaches the view; without one it does not', () => {
    expect(toView(row({ customer_disclosure: { address: '12 Elm St' } })).disclosure?.address).toBe(
      '12 Elm St',
    );
    expect(toView(row({ state: 'CONFIRMED' })).disclosure).toBeNull();
  });
});

describe('state copy (hostile keys)', () => {
  it('reads each known state in its own words and the fallback for anything else', () => {
    for (const state of Object.keys(STATE_COPY)) expect(stateCopy(state)).toBe(STATE_COPY[state]);
    for (const word of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '', 'WEIRD']) {
      expect(stateCopy(word), word).toBe(STATE_FALLBACK);
    }
  });
  it('covers the eight Fulfillment states', () => {
    expect(Object.keys(STATE_COPY).sort()).toEqual(
      [
        'ARRIVED',
        'CANCELLED',
        'CONFIRMED',
        'EN_ROUTE',
        'NO_SHOW',
        'RESCHEDULED',
        'SCHEDULED',
        'UNSCHEDULED',
      ].sort(),
    );
  });
});

describe('the reads', () => {
  it('lists the server rows in the server order, through the allowlist', async () => {
    const { api } = scripted(ok({ appointments: [row({ id: 'b' }), row({ id: 'a' })] }));
    const answer = await loadAppointments(api, 'c');
    expect(
      answer.ok && answer.data.kind === 'appointments' && answer.data.appointments.map((a) => a.id),
    ).toEqual(['b', 'a']);
  });
  it('a refused list is a refusal state; any other failure stays a failure', async () => {
    const refused = await loadAppointments(scripted(refusal(403, 'AUTH_FORBIDDEN')).api, 'c');
    expect(refused.ok && refused.data.kind).toBe('refused');
    const down = await loadAppointments(scripted(refusal(503, 'DATABASE_UNAVAILABLE')).api, 'c');
    expect(down.ok).toBe(false);
  });
  it('the detail reads the technician own read (FIX-FUL-007 D-5) and nothing else', async () => {
    const direct = scripted(ok(row({ allowed_actions: ['CANCEL', 'RESCHEDULE'] })));
    const one = await loadAppointment(direct.api, 'a1', 'c');
    expect(one.ok && one.data.id).toBe('a1');
    expect(one.ok && one.data.allowed).toEqual(['CANCEL', 'RESCHEDULE']);
    expect(direct.seen).toEqual(['getTechnicianAppointment']);
  });
  it('a refusal is the answer: no list is read in its place; an outage stays an outage', async () => {
    const refused = scripted(refusal(403, 'FULFILLMENT_ACTOR_NOT_PERMITTED'));
    const missing = await loadAppointment(refused.api, 'a1', 'c');
    expect(!missing.ok && missing.failure.kind === 'api' && missing.failure.status).toBe(403);
    expect(refused.seen).toEqual(['getTechnicianAppointment']);
    const outage = await loadAppointment(
      scripted(refusal(503, 'DATABASE_UNAVAILABLE')).api,
      'a1',
      'c',
    );
    expect(!outage.ok && outage.failure.kind === 'api' && outage.failure.status).toBe(503);
  });
});

describe('the progress allowance (FIX-TECH-005): provisional words, never the state', () => {
  it('reads exactly MARK_EN_ROUTE and MARK_ARRIVED, once each; state names are not words', () => {
    expect(
      allowedActionsOf({
        allowed_actions: ['MARK_EN_ROUTE', 'MARK_ARRIVED', 'MARK_EN_ROUTE', 'EN_ROUTE', 'ARRIVED'],
      }),
    ).toEqual(['MARK_EN_ROUTE', 'MARK_ARRIVED']);
  });
  it('a CONFIRMED or EN_ROUTE appointment with no allowance offers neither tap', () => {
    for (const state of ['CONFIRMED', 'EN_ROUTE', 'SCHEDULED']) {
      expect(toView(row({ state })).allowed, state).toEqual([]);
    }
  });
});
