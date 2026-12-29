import type { ApiClient, CommandOutcome } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { AT, N1, N2, inboxItem, inboxPage, readAnswer } from './fixtures.test-support';
import {
  markReadBody,
  markReadPayload,
  markReadStep,
  sendMarkRead,
  settleMarkRead,
} from './mark-read';
import { type InboxItem, parseInboxPage } from './read';

const C = '99999999-9999-4999-8999-999999999999';
const itemOf = (version: number): InboxItem => {
  const parsed = parseInboxPage(inboxPage([inboxItem(N1, { version })]));
  if (parsed.kind !== 'page' || parsed.page.items[0] === undefined) throw new Error('fixture');
  return parsed.page.items[0];
};
const failed = (state: string): CommandOutcome<unknown> =>
  ({
    ok: false,
    state,
    failure: { kind: 'api', status: 409, code: 'X', details: {}, correlationId: C },
    intent: { idempotencyKey: 'k', correlationId: C },
  }) as unknown as CommandOutcome<unknown>;

describe('FIX-HO-017 D-6: marking a notice read', () => {
  it('the body is exactly the version the inbox read', () => {
    expect(markReadBody(itemOf(5))).toEqual({ expected_version: 5 });
  });

  it('one intent per notice and version: the same notice at the same version shares a key', () => {
    expect(markReadStep(itemOf(2))).toBe(`notification-read:${N1}`);
    expect(markReadPayload(itemOf(2))).toBe(markReadPayload(itemOf(2)));
    expect(markReadPayload(itemOf(2))).not.toBe(markReadPayload(itemOf(3)));
  });

  it('calls markNotificationRead for the notice, with the intent key and its version', async () => {
    const calls: { operation: string; input: unknown }[] = [];
    const api = {
      call: (operation: string, input: unknown) => {
        calls.push({ operation, input });
        return Promise.resolve({ ok: true });
      },
    } as unknown as Pick<ApiClient, 'call'>;
    await sendMarkRead(api, itemOf(2), { idempotencyKey: 'key-1', correlationId: C });
    expect(calls).toEqual([
      {
        operation: 'markNotificationRead',
        input: {
          params: { notificationId: N1 },
          body: { expected_version: 2 },
          idempotencyKey: 'key-1',
          correlationId: C,
        },
      },
    ]);
  });

  it("shows the server's answer for this notice only", () => {
    const ok = (data: unknown) =>
      ({
        ok: true,
        data,
        replayed: false,
        intent: { idempotencyKey: 'k', correlationId: C },
      }) as CommandOutcome<unknown>;
    expect(settleMarkRead(ok(readAnswer(N1, 3)), itemOf(2))).toEqual({
      kind: 'read',
      answer: { id: N1, readAt: AT, version: 3 },
    });
    // a 200 naming another notice claims nothing
    expect(settleMarkRead(ok(readAnswer(N2, 3)), itemOf(2))).toEqual({ kind: 'unreadable' });
  });

  it('a 409 is a conflict; any other failure keeps its state and reference', () => {
    expect(settleMarkRead(failed('conflict'), itemOf(2))).toEqual({ kind: 'conflict' });
    expect(settleMarkRead(failed('forbidden'), itemOf(2))).toEqual({
      kind: 'failed',
      state: 'forbidden',
      reference: C,
    });
    expect(settleMarkRead(failed('offline'), itemOf(2))).toMatchObject({
      kind: 'failed',
      state: 'offline',
    });
  });
});
