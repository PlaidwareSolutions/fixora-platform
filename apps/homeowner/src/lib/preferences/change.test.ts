import type { ApiClient, CommandOutcome, Intent } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  type Change,
  changeBody,
  changePayload,
  changeStep,
  rereads,
  sendChange,
  settleChange,
} from './change';
import { C, changeAnswer } from './fixtures.test-support';

const OFF: Change = { channel: 'in_app', topic: 'service_updates', enabled: false };
const ON: Change = { ...OFF, enabled: true };
const intent: Intent = { idempotencyKey: 'key-1', correlationId: C };
const failed = (status: number, code: string, state: string): CommandOutcome<unknown> =>
  ({
    ok: false,
    state,
    failure: { kind: 'api', status, code, message: 'x', retryable: false, correlationId: C },
    intent,
  }) as unknown as CommandOutcome<unknown>;

describe('FIX-HO-017 Part 2 D-21: one preference change', () => {
  it('one intent per choice and per value confirmed', () => {
    expect(changeStep(OFF)).toBe('preference:in_app:service_updates');
    expect(changeStep(ON)).toBe(changeStep(OFF));
    expect([changePayload(ON), changePayload(OFF)]).toEqual(['on', 'off']);
  });

  it('sends exactly the confirmed value for the listed choice, with the intent key', async () => {
    const calls: { operation: string; input: Record<string, unknown> }[] = [];
    const api = {
      call: (operation: string, input: Record<string, unknown>) => {
        calls.push({ operation, input });
        return Promise.resolve({ ok: true, data: changeAnswer('service_updates', false) });
      },
    } as unknown as Pick<ApiClient, 'call'>;
    await sendChange(api, OFF, intent);
    expect(calls).toEqual([
      {
        operation: 'updateCommunicationPreference',
        input: {
          params: { channel: 'in_app', topic: 'service_updates' },
          body: { enabled: false },
          idempotencyKey: 'key-1',
          correlationId: C,
        },
      },
    ]);
    expect(changeBody(ON)).toEqual({ enabled: true });
  });

  it('turns the server answer into the outcome, never the value it hoped for', () => {
    const ok = (data: unknown) =>
      ({ ok: true, data, replayed: false, intent }) as CommandOutcome<unknown>;
    expect(settleChange(ok(changeAnswer('service_updates', false)), OFF)).toEqual({
      kind: 'recorded',
      answer: { channel: 'in_app', topic: 'service_updates', enabled: false },
    });
    // the server's own value is shown, even when it is not the one sent
    expect(settleChange(ok(changeAnswer('service_updates', true)), OFF)).toMatchObject({
      kind: 'recorded',
      answer: { enabled: true },
    });
    expect(settleChange(ok(changeAnswer('marketing', false)), OFF)).toEqual({ kind: 'unreadable' });
    expect(settleChange(failed(409, 'VERSION_CONFLICT', 'conflict'), OFF)).toEqual({
      kind: 'conflict',
    });
    expect(settleChange(failed(409, 'IDEMPOTENCY_KEY_REUSED', 'key_reused'), OFF)).toEqual({
      kind: 'conflict',
    });
    expect(
      settleChange(failed(422, 'IDENTITY_MARKETING_CONSENT_REQUIRED', 'validation'), ON),
    ).toEqual({ kind: 'refused' });
    expect(settleChange(failed(403, 'AUTH_FORBIDDEN', 'forbidden'), ON)).toEqual({
      kind: 'failed',
      state: 'forbidden',
      reference: C,
    });
  });

  it('every answer of the server re-reads; a failure that reached no answer does not', () => {
    expect(rereads({ kind: 'conflict' })).toBe(true);
    expect(rereads({ kind: 'refused' })).toBe(true);
    expect(rereads({ kind: 'unreadable' })).toBe(true);
    expect(
      rereads({ kind: 'recorded', answer: { channel: 'in_app', topic: 'x', enabled: true } }),
    ).toBe(true);
    expect(rereads({ kind: 'failed', state: 'offline' })).toBe(false);
  });
});
