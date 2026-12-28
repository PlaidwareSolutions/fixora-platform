import type { ApiClient, CommandOutcome, Intent } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  ALL_DOWN,
  createKeyedServer,
  createPresses,
} from '../onboarding-property/keyed-server.test-support';
import {
  type Change,
  changeBody,
  changePayload,
  changeStep,
  pressChange,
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
    // a repeated answer tells of an earlier try: nothing is claimed from it
    expect(
      settleChange(
        { ok: true, data: changeAnswer('service_updates', false), replayed: true, intent },
        OFF,
      ),
    ).toEqual({ kind: 'unconfirmed' });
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
    expect(rereads({ kind: 'unconfirmed' })).toBe(true);
    expect(rereads({ kind: 'failed', state: 'offline', answered: true })).toBe(true);
  });
});

describe('one confirmed change when the choice moves on another device', () => {
  /** The page and the server: `true` is on. */
  function page(initial: boolean) {
    const server = createKeyedServer(initial);
    const presses = createPresses();
    return {
      server,
      press: (enabled: boolean) => {
        const change = { ...ON, enabled };
        return pressChange(
          () =>
            presses.run<unknown>(changeStep(change), changePayload(change), async (intent) => {
              const answer = await server.send(intent, enabled);
              return answer.ok
                ? { ...answer, data: changeAnswer(change.topic, answer.data.value) }
                : answer;
            }),
          change,
        );
      },
    };
  }

  it('the opt-out made between two tries of one press is never reversed', async () => {
    const { server, press } = page(false);
    server.next.push({ lostThen: false });
    const result = await press(true);
    expect(result).toEqual({ kind: 'unconfirmed' });
    expect(rereads(result)).toBe(true);
    expect([server.state, server.done]).toEqual([false, [true]]);
  });

  it('nor when that press used a key kept from an earlier one', async () => {
    const { server, press } = page(false);
    server.next.push(...ALL_DOWN, { lostThen: false });
    expect(await press(true)).toMatchObject({ kind: 'failed' });
    expect(await press(true)).toEqual({ kind: 'unconfirmed' });
    expect([server.state, server.done]).toEqual([false, [true]]);
  });

  it('a new press after the choice moved back is really carried out, once', async () => {
    const { server, press } = page(false);
    server.next.push('lost', 'down', 'down');
    expect(await press(true)).toMatchObject({ kind: 'failed' });
    server.state = false; // another device
    expect(await press(true)).toMatchObject({ kind: 'recorded', answer: { enabled: true } });
    expect([server.state, server.done]).toEqual([true, [true, true]]);
    expect(new Set(server.keys.slice(0, 4)).size).toBe(1);
    expect(new Set(server.keys).size).toBe(2);
  });

  it('an opt-out between two tries of that second send is not reversed either', async () => {
    const { server, press } = page(false);
    server.next.push('lost', 'down', 'down');
    await press(true);
    server.state = false;
    // the old answer comes back (it does not count as a try), then the new send is undone elsewhere
    const kept = server.send.bind(server);
    let sends = 0;
    server.send = (intent, value) => {
      sends += 1;
      if (sends === 2) server.next.push({ lostThen: false });
      return kept(intent, value);
    };
    expect(await press(true)).toEqual({ kind: 'unconfirmed' });
    expect([server.state, server.done]).toEqual([false, [true, true]]);
  });

  it('reads again when the second send fails, because an answer had come', async () => {
    const { server, press } = page(false);
    server.next.push('lost', 'down', 'down');
    await press(true);
    server.state = false;
    const kept = server.send.bind(server);
    let sends = 0;
    server.send = (intent, value) => {
      sends += 1;
      if (sends === 2) server.next.push('refused');
      return kept(intent, value);
    };
    const result = await press(true);
    expect(result).toMatchObject({ kind: 'failed', state: 'forbidden', answered: true });
    expect(rereads(result)).toBe(true);
  });
});
