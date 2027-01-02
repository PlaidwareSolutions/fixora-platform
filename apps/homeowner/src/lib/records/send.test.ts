import type { ApiFailure, CommandOutcome, Intent } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createKeyedServer, createPresses } from '../onboarding-property/keyed-server.test-support';
import { type DataState, reduceData } from '../property-dashboard/revalidating-load';
import { HOME_SUBJECT, emptyMaintenanceDraft, emptyWarrantyDraft } from './form';
import { C, M1, P, W1, wireMaintenance, wireWarranty } from './fixtures.test-support';
import {
  type RecordAction,
  actionPayload,
  actionStep,
  closesForm,
  rereads,
  sendAction,
  settleAction,
} from './send';
import { noticeWords } from './notice';
import { RECORD_WORDS } from './words';

const intent: Intent = { idempotencyKey: C, correlationId: C };
const warranty: RecordAction = {
  propertyId: P,
  draft: { ...emptyWarrantyDraft(HOME_SUBJECT), providerName: 'Acme' },
};
const correction: RecordAction = { ...warranty, correcting: W1 };
const maintenance: RecordAction = {
  propertyId: P,
  draft: { ...emptyMaintenanceDraft(HOME_SUBJECT), performedOn: '2026-10-01', description: 'x' },
};

const api = (status: number, code: string): ApiFailure => ({
  kind: 'api',
  status,
  code,
  message: 'm',
  retryable: false,
  details: {},
  correlationId: C,
});
const failed = (state: string, failure: ApiFailure): CommandOutcome<unknown> =>
  ({ ok: false, state, failure, intent }) as CommandOutcome<unknown>;

describe('FIX-HO-016 D-11: one write per confirmed action, sent to the right operation', () => {
  it('names one step per form and one payload per body', () => {
    expect(actionStep(warranty)).toBe(`warranty:new:${P}:${actionPayload(warranty)}`);
    expect(actionStep(correction)).toBe(`warranty:correct:${W1}`);
    expect(actionStep({ ...maintenance, correcting: M1 })).toBe(`maintenance:correct:${M1}`);
    expect(actionPayload(warranty)).toBe(
      JSON.stringify({
        subject: { type: 'property', id: null },
        provider_name: 'Acme',
        start_date: null,
        end_date: null,
      }),
    );
  });

  it('a new entry whose answer was lost is one entry, also when another was sent in between', async () => {
    const server = createKeyedServer('');
    const commands = createPresses();
    const record = (action: RecordAction) =>
      commands.run(actionStep(action), actionPayload(action), (sent) =>
        server.send(sent, actionPayload(action)),
      );
    server.next.push('lost', 'lost', 'lost');
    expect((await record(warranty)).ok).toBe(false);
    expect((await record(maintenance)).ok).toBe(true);
    const other: RecordAction = {
      propertyId: P,
      draft: { ...emptyWarrantyDraft(HOME_SUBJECT), providerName: 'Other' },
    };
    expect((await record(other)).ok).toBe(true);
    expect((await record(warranty)).ok).toBe(true);
    expect(server.done).toEqual([warranty, maintenance, other].map(actionPayload));
    // answered: the same words are another entry from now on
    expect((await record(warranty)).ok).toBe(true);
    expect(server.done).toHaveLength(4);
  });

  it('calls each of the four operations with the key and the body', async () => {
    const calls: { op: string; input: Record<string, unknown> }[] = [];
    const fake = {
      call: (op: string, input: Record<string, unknown>) => {
        calls.push({ op, input });
        return Promise.resolve({ ok: true });
      },
    } as never;
    await sendAction(fake, warranty, intent);
    await sendAction(fake, correction, intent);
    await sendAction(fake, maintenance, intent);
    await sendAction(fake, { ...maintenance, correcting: M1 }, intent);
    expect(calls.map((c) => c.op)).toEqual([
      'recordWarranty',
      'correctWarranty',
      'recordMaintenanceCompletion',
      'correctMaintenanceRecord',
    ]);
    expect(calls[1]?.input).toMatchObject({
      params: { propertyId: P, warrantyId: W1 },
      idempotencyKey: C,
    });
    expect(calls[3]?.input).toMatchObject({ params: { propertyId: P, maintenanceRecordId: M1 } });
  });
});

describe('FIX-HO-016 D-12: the outcome is the server answer only', () => {
  it('a 201 with a readable record is recorded; an unreadable one claims nothing more', () => {
    const ok = (data: unknown) =>
      ({ ok: true, data, replayed: false, intent }) as CommandOutcome<unknown>;
    expect(settleAction(ok(wireWarranty()), warranty).kind).toBe('recorded');
    expect(settleAction(ok(wireMaintenance()), maintenance).kind).toBe('recorded');
    expect(settleAction(ok({ warranty_id: W1 }), warranty).kind).toBe('unreadable');
    // a maintenance answer to a warranty write is not a recorded warranty
    expect(settleAction(ok(wireMaintenance()), warranty).kind).toBe('unreadable');
  });

  it('maps each refusal by its code, never as success', () => {
    expect(settleAction(failed('conflict', api(409, 'HOME_PROPERTY_ARCHIVED')), warranty)).toEqual({
      kind: 'archived',
    });
    expect(
      settleAction(failed('conflict', api(409, 'HOME_RECORD_SUPERSEDED')), correction),
    ).toEqual({ kind: 'already_corrected' });
    expect(
      settleAction(failed('not_found', api(404, 'HOME_RECORD_NOT_FOUND')), correction),
    ).toEqual({ kind: 'subject_gone' });
    expect(settleAction(failed('not_found', api(404, 'HOME_SUBJECT_NOT_FOUND')), warranty)).toEqual(
      { kind: 'subject_gone' },
    );
    expect(
      settleAction(failed('not_found', api(404, 'HOME_PROPERTY_NOT_FOUND')), warranty).kind,
    ).toBe('property_gone');
    const refused = failed('forbidden', api(403, 'AUTH_FORBIDDEN'));
    expect(settleAction(refused, warranty)).toEqual({ kind: 'refused' });
    // refused after a try without an answer: nobody can say that nothing was recorded
    expect(settleAction({ ...refused, unclear: true } as never, warranty)).toMatchObject({
      kind: 'failed',
      state: 'key_reused',
    });
    expect(settleAction(failed('validation', api(400, 'HOME_REQUEST_INVALID')), warranty)).toEqual({
      kind: 'invalid',
    });
    expect(
      settleAction(failed('key_reused', api(409, 'IDEMPOTENCY_KEY_REUSED')), warranty),
    ).toEqual({ kind: 'failed', state: 'key_reused', reference: C });
    expect(
      settleAction(failed('offline', { kind: 'network', correlationId: C }), warranty),
    ).toEqual({ kind: 'failed', state: 'offline', reference: C, unclear: true });
  });

  it('re-reads after a send that may have arrived, not after one that did not', () => {
    const after = (state: string, failure: ApiFailure, more = {}) =>
      rereads(settleAction({ ...failed(state, failure), ...more }, warranty));
    expect(after('offline', { kind: 'network', correlationId: C })).toBe(true);
    expect(after('unavailable', api(503, 'DATABASE_COMMIT_UNKNOWN'))).toBe(true);
    expect(after('in_progress', api(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS'))).toBe(true);
    expect(after('rate_limited', api(429, 'API_RATE_LIMITED'))).toBe(false);
    // the same answer after a try that had none
    expect(after('rate_limited', api(429, 'API_RATE_LIMITED'), { unclear: true })).toBe(true);
    expect(after('offline', { kind: 'aborted', notSent: true, correlationId: C })).toBe(false);
  });

  it('a confirm that closes says that nothing was sent only when nothing was', () => {
    const words = (unclear: boolean, correction = false) =>
      noticeWords({ kind: 'confirm_closed', unclear, correction });
    expect(words(false)).toContain('nothing was sent');
    expect(words(true)).not.toContain('nothing was sent');
    // a correction may have been sent and refused
    expect(words(false, true)).toBe(
      'The entry on this page was changed, so this form was closed. Nothing was recorded from it.',
    );
    expect(words(true, true)).toBe(words(true));
    expect(words(true)).toContain('It may have been recorded. Check the entries here');
  });

  it('a read that fails after it leaves the entries shown, and the words that say what to do', () => {
    const shown: DataState<string> = { phase: 'success', data: 'entries', stale: false };
    const failure: ApiFailure = { kind: 'network', correlationId: C };
    expect(reduceData(shown, { type: 'failed', state: 'offline', failure })).toMatchObject({
      phase: 'success',
      data: 'entries',
      stale: true,
    });
    const result = settleAction(failed('offline', failure), warranty);
    for (const since of ['landed', 'failed', 'running'] as const)
      expect(noticeWords({ kind: 'result', result, correction: false }, since)).toBe(
        RECORD_WORDS.notConfirmed,
      );
    expect(closesForm(result)).toBe(false);
  });

  it('re-reads after every answer but a failed send; closes the form only when it cannot be sent as it is', () => {
    expect(rereads({ kind: 'archived' })).toBe(true);
    expect(rereads({ kind: 'failed', state: 'offline' })).toBe(false);
    expect(closesForm({ kind: 'already_corrected' })).toBe(true);
    expect(closesForm({ kind: 'archived' })).toBe(false);
    expect(closesForm({ kind: 'refused' })).toBe(false);
  });
});
