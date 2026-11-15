import type { ApiFailure, ApiResult, AppointmentCommandResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import type { ActionIntent } from './action-intents';
import {
  APPOINTMENT_ACTION_OPERATIONS,
  CANCEL_REASON_CODES,
  cancelPayload,
  proposeWindow,
  reasonLabel,
  resolvesIntent,
  sendCancel,
  sendReschedule,
  settleCancel,
  settleReschedule,
} from './appointment-actions';

const failure = (status: number, code: string, details = {}): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'SERVER TEXT MUST NOT BE READ',
    retryable: false,
    details,
    correlationId: 'ref-1',
  } satisfies ApiFailure,
});
const down = (kind: 'network' | 'timeout'): ApiResult<never> => ({
  ok: false,
  failure: { kind, correlationId: 'ref-1' },
});
const ok = <T>(data: T, replayed = false): ApiResult<T> => ({
  ok: true,
  status: 200,
  data,
  replayed,
  correlationId: 'c',
});
function scripted(...answers: ApiResult<unknown>[]) {
  const seen: { operation: string; input: Record<string, unknown> }[] = [];
  const queue = [...answers];
  return {
    seen,
    api: {
      call: (operation: string, input: Record<string, unknown>) => {
        seen.push({ operation, input });
        return Promise.resolve(queue.shift() ?? down('network'));
      },
    } as never,
  };
}
const session = { withRenewal: <T>(call: () => Promise<T>) => call() } as never;
const instant = { sleep: () => Promise.resolve(), backoffMs: 0 };
const intent = (
  action: 'reschedule' | 'cancel',
  payload: Record<string, unknown>,
): ActionIntent => ({
  subjectId: 'a1',
  action,
  idempotencyKey: '11111111-1111-4111-8111-111111111111',
  correlationId: '22222222-2222-4222-8222-222222222222',
  payload,
  createdAt: 1,
});
const appointment = (state = 'RESCHEDULED') => ({
  appointment: {
    id: 'a1',
    service_request_id: 'r1',
    state,
    window_starts_at: '2030-01-06T15:00:00Z',
    window_ends_at: '2030-01-06T17:00:00Z',
    version: 4,
  },
});
const WINDOW = { starts_at: '2030-01-06T15:00:00.000Z', ends_at: '2030-01-06T17:00:00.000Z' };

describe('the input checks are structural only', () => {
  it('builds the window from typed UTC minutes and refuses what is not a real, ordered pair', () => {
    expect(proposeWindow('2030-01-06T15:00', '2030-01-06T17:00')).toEqual({
      ok: true,
      payload: WINDOW,
    });
    expect(proposeWindow('', '2030-01-06T17:00')).toEqual({ ok: false, problem: 'start' });
    expect(proposeWindow('2030-01-06T15:00', 'x')).toEqual({ ok: false, problem: 'end' });
    expect(proposeWindow('2030-01-06T17:00', '2030-01-06T15:00')).toEqual({
      ok: false,
      problem: 'order',
    });
    expect(proposeWindow('2030-01-06T15:00', '2030-01-06T15:00')).toEqual({
      ok: false,
      problem: 'order',
    });
  });
  it('holds no lead time, length or overlap rule: a one-minute window in the past passes the client', () => {
    expect(proposeWindow('2001-01-01T00:00', '2001-01-01T00:01').ok).toBe(true);
  });
  it('offers only the listed reasons and reads labels with own keys', () => {
    expect(CANCEL_REASON_CODES).toEqual(['SCHEDULING_CONFLICT', 'OTHER']);
    expect(cancelPayload('OTHER')).toEqual({ reason_code: 'OTHER' });
    for (const bad of ['', 'NO_LONGER_NEEDED', '__proto__', 'constructor']) {
      expect(cancelPayload(bad), bad).toBeUndefined();
    }
    expect(reasonLabel('__proto__')).toBe('__proto__');
    expect(reasonLabel('OTHER')).toBe('Another reason');
  });
  it('names exactly the two writes', () => {
    expect([...APPOINTMENT_ACTION_OPERATIONS].sort()).toEqual([
      'cancelAppointmentAsTechnician',
      'rescheduleAppointmentAsTechnician',
    ]);
  });
});

describe('the writes (D6): the stored key and the stored body, every time', () => {
  it('reschedule sends the stored window and key to the appointment path', async () => {
    const { api, seen } = scripted(ok(appointment()));
    const outcome = await sendReschedule(api, session, 'a1', intent('reschedule', WINDOW));
    expect(outcome.ok).toBe(true);
    expect(seen[0]?.operation).toBe('rescheduleAppointmentAsTechnician');
    expect(seen[0]?.input).toMatchObject({
      params: { appointmentId: 'a1' },
      body: WINDOW,
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
    });
  });
  it('a lost response is retried with the SAME key and the SAME body, never new ones', async () => {
    const { api, seen } = scripted(down('timeout'), down('network'), ok(appointment(), true));
    const outcome = await sendReschedule(api, session, 'a1', intent('reschedule', WINDOW), instant);
    expect(settleReschedule(outcome)).toMatchObject({ kind: 'rescheduled' });
    expect(new Set(seen.map((s) => s.input.idempotencyKey)).size).toBe(1);
    expect(seen).toHaveLength(3);
    for (const s of seen) expect(s.input.body).toEqual(WINDOW);
  });
  it('cancel sends only the stored reason code', async () => {
    const { api, seen } = scripted(down('network'), ok(appointment('CANCELLED')));
    const outcome = await sendCancel(
      api,
      session,
      'a1',
      intent('cancel', { reason_code: 'OTHER' }),
      instant,
    );
    expect(seen.map((s) => s.operation)).toEqual([
      'cancelAppointmentAsTechnician',
      'cancelAppointmentAsTechnician',
    ]);
    expect(seen[1]?.input.body).toEqual({ reason_code: 'OTHER' });
    expect(settleCancel(outcome)).toMatchObject({ kind: 'cancelled' });
  });
  it('a settled success shows the appointment the server returned, through the allowlist', async () => {
    const hostile = {
      appointment: { ...appointment().appointment, street_address: '1 Hostile St' },
    };
    const { api } = scripted(ok(hostile));
    const settled = settleCancel(
      await sendCancel(api, session, 'a1', intent('cancel', { reason_code: 'OTHER' })),
    );
    expect(settled.kind).toBe('cancelled');
    expect(JSON.stringify(settled)).not.toContain('Hostile');
  });
});

describe('settled states by code only (D8)', () => {
  const settle = async (answer: ApiResult<AppointmentCommandResponse>) => {
    const { api } = scripted(answer);
    return settleReschedule(
      await sendReschedule(api, session, 'a1', intent('reschedule', WINDOW), {
        ...instant,
        attempts: 2,
      }),
    );
  };
  it('each known code is its own state', async () => {
    expect(await settle(failure(422, 'FULFILLMENT_RESCHEDULE_LIMIT'))).toEqual({ kind: 'limit' });
    expect(await settle(failure(409, 'FULFILLMENT_APPOINTMENT_OVERLAP'))).toEqual({
      kind: 'overlap',
    });
    expect(
      await settle(failure(422, 'FULFILLMENT_APPOINTMENT_WINDOW_INVALID', { reason: 'TOO_SOON' })),
    ).toEqual({
      kind: 'window_invalid',
    });
  });
  it('a window refusal never claims a reason the code does not prove', async () => {
    const settled = await settle(
      failure(422, 'FULFILLMENT_APPOINTMENT_WINDOW_INVALID', { reason: 'TOO_SOON' }),
    );
    expect(JSON.stringify(settled)).not.toMatch(/TOO_SOON|SOON|lead/i);
  });
  it('a conflict, whatever its code, is read again and never guessed (the state is reread; its title claims no cause)', async () => {
    for (const code of [
      'VERSION_CONFLICT',
      'FULFILLMENT_INVALID_STATE_TRANSITION',
      'FULFILLMENT_WRITE_CONFLICT',
      'X',
    ]) {
      expect(await settle(failure(409, code)), code).toEqual({ kind: 'reread' });
    }
  });
  it('forbidden and validation are neutral states', async () => {
    expect(await settle(failure(403, 'AUTH_FORBIDDEN'))).toEqual({ kind: 'forbidden' });
    expect(await settle(failure(400, 'FULFILLMENT_REQUEST_INVALID'))).toEqual({ kind: 'invalid' });
  });
  it('no answer is NOT final and keeps the key; every other state resolves the intent', async () => {
    expect(await settle(down('network'))).toEqual({ kind: 'unconfirmed' });
    expect(await settle(down('timeout'))).toEqual({ kind: 'unconfirmed' });
    expect(await settle(failure(503, 'DATABASE_UNAVAILABLE'))).toEqual({ kind: 'unconfirmed' });
    expect(await settle(failure(401, 'AUTH_CREDENTIAL_EXPIRED'))).toEqual({ kind: 'unconfirmed' });
    // an unreadable answer is an unknown outcome too: the key stays
    expect(await settle(failure(500, 'INTERNAL_UNEXPECTED'))).toEqual({ kind: 'unconfirmed' });
    expect(
      await settle({ ok: false, failure: { kind: 'malformed', status: 200, correlationId: 'r' } }),
    ).toEqual({ kind: 'unconfirmed' });
    expect(await settle({ ok: false, failure: { kind: 'aborted', correlationId: 'r' } })).toEqual({
      kind: 'unconfirmed',
    });
    expect(resolvesIntent({ kind: 'unconfirmed' })).toBe(false);
    for (const kind of [
      'limit',
      'overlap',
      'window_invalid',
      'invalid',
      'forbidden',
      'reread',
    ] as const) {
      expect(resolvesIntent({ kind }), kind).toBe(true);
    }
  });
  it('a definitive unknown failure is shown with its support reference, never its message', async () => {
    const settled = await settle(failure(404, 'FULFILLMENT_APPOINTMENT_NOT_FOUND'));
    expect(settled).toEqual({ kind: 'failed', state: 'not_found', reference: 'ref-1' });
    expect(JSON.stringify(settled)).not.toContain('SERVER TEXT');
  });
});
