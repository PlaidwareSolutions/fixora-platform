import type { ApiFailure, ApiResult, CommandOutcome, Intent } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ACTION_WORDS,
  type CompletionAction,
  PROBLEM_WORDS,
  SIGNOFF_INTERIM_LABEL,
  SIGNOFF_WORDS,
  STATEMENT_MAX,
  actionPayload,
  actionStep,
  attemptAction,
  keepsAttempt,
  sendAction,
  settleAction,
  signoffWordingShown,
  statementLength,
  statementProblem,
} from './completion-actions';

const WO = '55555555-5555-4555-8555-555555555555';
const INTENT: Intent = { idempotencyKey: 'key-1', correlationId: 'corr-1' };
const SIGNOFF: CompletionAction = { kind: 'signoff', version: 7 };
const CONCERN: CompletionAction = { kind: 'concern', version: 7, statement: 'It still drips.' };

const apiFailure = (status: number, code: string): ApiFailure => ({
  kind: 'api',
  status,
  code,
  message: 'x',
  retryable: false,
  details: {},
  correlationId: 'corr-1',
});
const failed = (failure: ApiFailure, state: string): CommandOutcome<unknown> =>
  ({ ok: false, state, failure, intent: INTENT }) as CommandOutcome<unknown>;

/** A recording API client: every call, with its operation and input. */
function recorder(answer: ApiResult<unknown> = { ok: true, data: {}, replayed: false } as never) {
  const calls: { operation: string; input: Record<string, unknown> }[] = [];
  return {
    calls,
    api: {
      call: (operation: string, input: Record<string, unknown>) => {
        calls.push({ operation, input });
        return Promise.resolve(answer);
      },
    } as never,
  };
}

describe('FIX-HO-014 H-6, H-8: the completion page commands', () => {
  it('the statement bound is the server one (1 to 4000 code points, something visible, no control character but tab and line breaks)', () => {
    expect(STATEMENT_MAX).toBe(4000);
    expect(statementProblem('')).toBe('empty');
    expect(statementProblem(' \n\t ')).toBe('empty');
    expect(statementProblem('bell\u0007')).toBe('control');
    expect(statementProblem('a'.repeat(4001))).toBe('too_long');
    expect(statementProblem('a'.repeat(4000))).toBeUndefined();
    expect(statementProblem('line one\nline two\ttabbed\r\n')).toBeUndefined();
    // code points, as the server counts: 4000 emoji are 8000 UTF-16 units and still fit
    const emoji = '\u{1F527}'.repeat(4000);
    expect(emoji.length).toBe(8000);
    expect(statementLength(emoji)).toBe(4000);
    expect(statementProblem(emoji)).toBeUndefined();
    expect(statementProblem(`${emoji}x`)).toBe('too_long');
    // the bound in the published contract
    const yaml = readFileSync(
      resolve(import.meta.dirname, '../../../../../contracts/api/openapi.yaml'),
      'utf8',
    );
    const body =
      /CustomerConcernRequest:[\s\S]*?statement: \{ type: string, minLength: 1, maxLength: (\d+) \}/.exec(
        yaml,
      );
    expect(body?.[1]).toBe(String(STATEMENT_MAX));
  });

  it('sends exactly the confirmed action with the read version, the intent key and nothing else', async () => {
    const r = recorder();
    await sendAction(r.api, WO, SIGNOFF, INTENT);
    await sendAction(r.api, WO, CONCERN, INTENT);
    expect(r.calls).toEqual([
      {
        operation: 'recordCustomerSignoffAsHomeowner',
        input: {
          params: { workOrderId: WO },
          body: { expected_version: 7 },
          idempotencyKey: 'key-1',
          correlationId: 'corr-1',
        },
      },
      {
        operation: 'recordCustomerConcern',
        input: {
          params: { workOrderId: WO },
          body: { expected_version: 7, statement: 'It still drips.' },
          idempotencyKey: 'key-1',
          correlationId: 'corr-1',
        },
      },
    ]);
  });

  it('one intent per action and work order; the payload changes with the version and the text, so a retry of the same attempt keeps its key and an edit gets a new one', () => {
    expect(actionStep(WO, SIGNOFF)).toBe(`signoff:${WO}`);
    expect(actionStep(WO, CONCERN)).toBe(`concern:${WO}`);
    expect(actionPayload(SIGNOFF)).toBe('7');
    expect(actionPayload({ kind: 'signoff', version: 8 })).not.toBe(actionPayload(SIGNOFF));
    expect(actionPayload({ ...CONCERN, statement: 'Other words.' })).not.toBe(
      actionPayload(CONCERN),
    );
    expect(actionPayload({ ...CONCERN, version: 8 })).not.toBe(actionPayload(CONCERN));
  });

  it('settles from the server answer only: recorded on 200; 409 conflict; 401 recent sign-in is a step-up; 422 not approved; 403 refused; 400 invalid; offline', () => {
    const ok = { ok: true, data: {}, replayed: false, intent: INTENT } as const;
    expect(settleAction(ok, 'signoff')).toEqual({
      kind: 'recorded',
      action: 'signoff',
      correlationId: INTENT.correlationId,
    });
    expect(settleAction(ok, 'concern')).toEqual({
      kind: 'recorded',
      action: 'concern',
      correlationId: INTENT.correlationId,
    });
    expect(
      settleAction(failed(apiFailure(409, 'VERSION_CONFLICT'), 'conflict'), 'signoff'),
    ).toEqual({ kind: 'conflict' });
    expect(
      settleAction(
        failed(apiFailure(401, 'AUTH_RECENT_SIGN_IN_REQUIRED'), 'session_expired'),
        'concern',
      ),
    ).toEqual({ kind: 'step_up' });
    expect(
      settleAction(
        failed(apiFailure(422, 'SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED'), 'validation'),
        'signoff',
      ),
    ).toEqual({ kind: 'not_approved' });
    const refused = failed(apiFailure(403, 'AUTH_FORBIDDEN'), 'forbidden');
    expect(settleAction(refused, 'signoff')).toEqual({ kind: 'refused' });
    // refused after a try without an answer: nobody can say that nothing was recorded
    for (const action of ['signoff', 'concern'] as const)
      expect(settleAction({ ...refused, unclear: true } as never, action)).toMatchObject({
        kind: 'failed',
        state: 'key_reused',
      });
    expect(
      settleAction(failed(apiFailure(400, 'SERVICE_REQUEST_INVALID'), 'validation'), 'concern'),
    ).toEqual({ kind: 'invalid' });
    expect(
      settleAction(failed({ kind: 'network', correlationId: 'corr-1' }, 'offline'), 'signoff'),
    ).toEqual({ kind: 'offline' });
    expect(
      settleAction(failed(apiFailure(503, 'DATABASE_UNAVAILABLE'), 'unavailable'), 'signoff'),
    ).toEqual({ kind: 'failed', state: 'unavailable', reference: 'corr-1' });
  });

  it('offline never commits: nothing is sent while the device is offline; online the runner sends once with the step and payload', async () => {
    const r = recorder();
    const runs: [string, string][] = [];
    const run = async (
      step: string,
      payload: string,
      send: (intent: Intent) => Promise<ApiResult<unknown>>,
    ): Promise<CommandOutcome<unknown>> => {
      runs.push([step, payload]);
      const answer = await send(INTENT);
      return answer.ok
        ? { ok: true, data: answer.data, replayed: false, intent: INTENT }
        : failed(answer.failure, 'unexpected');
    };
    expect(await attemptAction({ api: r.api, online: () => false, run }, WO, CONCERN)).toEqual({
      kind: 'offline',
    });
    expect(r.calls).toEqual([]);
    expect(runs).toEqual([]);
    expect(await attemptAction({ api: r.api, online: () => true, run }, WO, CONCERN)).toEqual({
      kind: 'recorded',
      action: 'concern',
      correlationId: INTENT.correlationId,
    });
    expect(runs).toEqual([[`concern:${WO}`, `7:It still drips.`]]);
    expect(r.calls).toHaveLength(1);
  });

  it('a step-up, a lost connection or a failure keeps the attempt (same key, same text); an answer the server gave closes it', () => {
    for (const kind of ['step_up', 'offline'] as const) expect(keepsAttempt({ kind })).toBe(true);
    expect(keepsAttempt({ kind: 'failed', state: 'unavailable' })).toBe(true);
    for (const kind of ['conflict', 'not_approved', 'refused', 'invalid'] as const)
      expect(keepsAttempt({ kind })).toBe(false);
    expect(keepsAttempt({ kind: 'recorded', action: 'signoff' })).toBe(false);
  });

  it('OD-W7-13: the interim sign-off wording is shown in test environments only, labelled with the founder round 16 label', () => {
    expect(signoffWordingShown('development')).toBe(true);
    expect(signoffWordingShown('staging')).toBe(true);
    expect(signoffWordingShown('production')).toBe(false);
    expect(SIGNOFF_INTERIM_LABEL).toBe('INTERIM — pending counsel review');
    // OD-W7-07 A: the statement is the founder meaning, nothing about money
    expect(SIGNOFF_WORDS.statement).toBe('The work was completed as described.');
  });

  it('no money word and no window, countdown or automatic close in any wording (W7-C10; OD-W7-07 A)', () => {
    const MONEY =
      /\$|\bprice|\bcost|\bestimate|\bquote|\bpay(ment|ing)?\b|\bfee\b|\bcharge|\bdeposit|\bbill|\binvoice|\brefund|\bamount|\btotal\b/i;
    const WINDOW = /\bwithin\b|\bhours?\b|\bdays?\b|\bexpire|\bautomatic|\bdeadline|\bcountdown/i;
    const words = [
      ...Object.values(SIGNOFF_WORDS),
      ...Object.values(PROBLEM_WORDS).filter((v) => typeof v === 'string'),
      ...Object.values(PROBLEM_WORDS.errors),
      PROBLEM_WORDS.counter(12),
      ...Object.values(ACTION_WORDS).filter((v) => typeof v === 'string'),
      ...Object.values(ACTION_WORDS.recorded),
    ];
    for (const text of words) {
      expect(MONEY.test(text), text).toBe(false);
      expect(WINDOW.test(text), text).toBe(false);
    }
  });
});
