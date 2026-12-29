import type { ApiFailure, ApiResult, CommandOutcome, Intent } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  FEEDBACK_QUESTIONS,
  clearChoice,
  feedbackAnswers,
  feedbackPayload,
  feedbackStep,
  keepsFeedback,
  loadFeedback,
  readFeedback,
  sendFeedback,
  settleFeedback,
} from './feedback';

const WO = '55555555-5555-4555-8555-555555555555';
const REVIEW = '66666666-6666-4666-8666-666666666666';
const INTENT: Intent = { idempotencyKey: 'key-1', correlationId: 'corr-1' };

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

const review = (over: Record<string, unknown> = {}) => ({
  id: REVIEW,
  work_order_id: WO,
  state: 'REQUESTED',
  requested_at: '2026-12-01T09:00:00.000Z',
  submitted_at: null,
  answers: {},
  version: 1,
  ...over,
});

describe('FIX-HO-014 Part 4 (P4-9): the private feedback module', () => {
  it("holds the founder's five questions and answers word for word, in order (round 34 item 5), and the contract's codes", () => {
    expect(
      FEEDBACK_QUESTIONS.map((q) => `${q.question} ${q.answers.map(([, l]) => l).join(' / ')}`),
    ).toEqual([
      'Did the technician arrive in the scheduled window? Yes / No',
      'Was the work explained clearly before it started? Yes / Partly / No',
      'Is the problem fixed? Yes / Partly / No / Too early to tell',
      'Was the work area left clean? Yes / No',
      'Would you book us again? Yes / Maybe / No',
    ]);
    const decision = readFileSync(
      resolve(
        import.meta.dirname,
        '../../../../../docs/01-business/founder-decisions/founder-round-34.md',
      ),
      'utf8',
    );
    FEEDBACK_QUESTIONS.forEach((q, i) => {
      expect(decision).toContain(
        `${String(i + 1)}. ${q.question} ${q.answers.map(([, l]) => l).join(' / ')}`,
      );
    });
    const yaml = readFileSync(
      resolve(import.meta.dirname, '../../../../../contracts/api/openapi.yaml'),
      'utf8',
    );
    const request = /SubmitReviewRequest:[\s\S]*?(?=\n {4}\S)/.exec(yaml)?.[0] ?? '';
    for (const q of FEEDBACK_QUESTIONS) {
      expect(request).toContain(
        `${q.key}: { type: string, enum: [${q.answers.map(([c]) => c).join(', ')}] }`,
      );
    }
  });

  it('reads the request from the server answer only: REQUESTED with its version, SUBMITTED as sent, anything else as no section', () => {
    expect(readFeedback(review())).toEqual({ kind: 'requested', reviewId: REVIEW, version: 1 });
    expect(readFeedback(review({ state: 'SUBMITTED', version: 2 }))).toEqual({ kind: 'sent' });
    for (const bad of [
      null,
      [],
      'x',
      review({ id: 'nope' }),
      review({ state: 'PUBLISHED' }),
      review({ version: 0 }),
      review({ version: '1' }),
    ]) {
      expect(readFeedback(bad)).toEqual({ kind: 'none' });
    }
  });

  it('one read; a refusal or a missing request is no section, any other failure is the load failing', async () => {
    const ok = recorder({ ok: true, data: review(), replayed: false } as never);
    expect(await loadFeedback(ok.api, WO, 'corr-1')).toEqual({
      ok: true,
      data: { kind: 'requested', reviewId: REVIEW, version: 1 },
    });
    expect(ok.calls).toEqual([
      {
        operation: 'getWorkOrderReview',
        input: { params: { workOrderId: WO }, correlationId: 'corr-1' },
      },
    ]);
    const refused = recorder({ ok: false, failure: apiFailure(403, 'AUTH_FORBIDDEN') } as never);
    expect(await loadFeedback(refused.api, WO, 'corr-1')).toEqual({
      ok: true,
      data: { kind: 'none' },
    });
    const down = { ok: false, failure: apiFailure(503, 'DATABASE_UNAVAILABLE') } as never;
    expect(await loadFeedback(recorder(down).api, WO, 'corr-1')).toEqual(down);
  });

  it('review m2: Clear takes back one answer, which is then not sent', () => {
    const choices = { problem_fixed: 'PARTLY', area_left_clean: 'NO' };
    const cleared = clearChoice(choices, 'problem_fixed');
    expect(cleared).toEqual({ area_left_clean: 'NO' });
    expect(feedbackAnswers(cleared)).toEqual({ area_left_clean: 'NO' });
    expect(clearChoice(cleared, 'would_book_again')).toEqual({ area_left_clean: 'NO' });
    expect(choices).toEqual({ problem_fixed: 'PARTLY', area_left_clean: 'NO' });
  });

  it('sends only the chosen answers, each a code its question offers; none chosen sends an empty object', () => {
    expect(feedbackAnswers({})).toEqual({});
    expect(
      feedbackAnswers({ arrived_in_window: 'NO', problem_fixed: 'TOO_EARLY_TO_TELL' }),
    ).toEqual({ arrived_in_window: 'NO', problem_fixed: 'TOO_EARLY_TO_TELL' });
    // a code another question offers, or none, is never sent
    expect(feedbackAnswers({ arrived_in_window: 'MAYBE', area_left_clean: 'Great' })).toEqual({});
    expect(feedbackStep(REVIEW)).toBe(`feedback:${REVIEW}`);
    expect(feedbackPayload(1, { would_book_again: 'YES' })).toBe('1:{"would_book_again":"YES"}');
  });

  it('nothing is sent offline; online, one send through the runner with the read version and the intent key', async () => {
    const offline = recorder();
    const runs: string[] = [];
    const result = await sendFeedback(
      {
        api: offline.api,
        online: () => false,
        run: () => {
          runs.push('run');
          return Promise.resolve({ ok: true } as never);
        },
      },
      { reviewId: REVIEW, version: 3 },
      { would_book_again: 'MAYBE' },
    );
    expect(result).toEqual({ kind: 'offline' });
    expect(runs).toEqual([]);
    expect(offline.calls).toEqual([]);

    const online = recorder();
    const steps: [string, string][] = [];
    const sent = await sendFeedback(
      {
        api: online.api,
        online: () => true,
        run: async (step, payload, send) => {
          steps.push([step, payload]);
          const answer = await send(INTENT);
          return { ok: true, data: answer.ok ? answer.data : undefined, intent: INTENT } as never;
        },
      },
      { reviewId: REVIEW, version: 3 },
      { would_book_again: 'MAYBE' },
    );
    expect(sent).toEqual({ kind: 'sent', correlationId: 'corr-1' });
    expect(steps).toEqual([[`feedback:${REVIEW}`, '3:{"would_book_again":"MAYBE"}']]);
    expect(online.calls).toEqual([
      {
        operation: 'submitReview',
        input: {
          params: { reviewId: REVIEW },
          body: { expected_version: 3, answers: { would_book_again: 'MAYBE' } },
          idempotencyKey: 'key-1',
          correlationId: 'corr-1',
        },
      },
    ]);
  });

  it("settles from the server's answer only; a conflict (already sent, or stale) re-reads; only a lost answer keeps the attempt", () => {
    expect(settleFeedback({ ok: true, intent: INTENT } as never)).toEqual({
      kind: 'sent',
      correlationId: 'corr-1',
    });
    expect(
      settleFeedback(failed(apiFailure(409, 'ENGAGEMENT_INVALID_STATE_TRANSITION'), 'conflict')),
    ).toEqual({ kind: 'conflict' });
    expect(settleFeedback(failed(apiFailure(409, 'VERSION_CONFLICT'), 'conflict'))).toEqual({
      kind: 'conflict',
    });
    const refused = failed(apiFailure(403, 'AUTH_FORBIDDEN'), 'forbidden');
    expect(settleFeedback(refused)).toEqual({ kind: 'refused' });
    // refused after a try without an answer: nobody can say that nothing was recorded
    expect(settleFeedback({ ...refused, unclear: true } as never)).toMatchObject({
      kind: 'failed',
      state: 'key_reused',
    });
    expect(
      settleFeedback(failed(apiFailure(400, 'ENGAGEMENT_REQUEST_INVALID'), 'validation')),
    ).toEqual({ kind: 'invalid' });
    expect(settleFeedback(failed(apiFailure(401, 'AUTH_REQUIRED'), 'session_expired'))).toEqual({
      kind: 'step_up',
    });
    expect(settleFeedback(failed(apiFailure(500, 'X'), 'unexpected'))).toEqual({
      kind: 'failed',
      state: 'unexpected',
      reference: 'corr-1',
    });
    expect(keepsFeedback({ kind: 'sent' })).toBe(false);
    expect(keepsFeedback({ kind: 'conflict' })).toBe(false);
    expect(keepsFeedback({ kind: 'offline' })).toBe(true);
    expect(keepsFeedback({ kind: 'step_up' })).toBe(true);
  });
});
