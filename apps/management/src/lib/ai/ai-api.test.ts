import { describe, expect, it } from 'vitest';

import { keyOf, ok, problem, setup } from '../test-api';
import { unreadStates } from './evidence';
import {
  decideAiRollout,
  proposeAiRollout,
  readAgreement,
  readAi,
  readCost,
  registerModel,
  registerPrompt,
} from './ai-api';

const ROLLOUT = '90000000-0000-4000-8000-000000000001';
const SET = {
  model_version_id: 'a0000000-0000-4000-8000-000000000001',
  prompt_version_id: 'b0000000-0000-4000-8000-000000000002',
  rule_version_id: 'c0000000-0000-4000-8000-000000000001',
};
const LIST = { environment: 'staging', active: null, rollouts: [], next_after: null };
const VERSIONS = { models: [], prompts: [], rules: [] };
const ACTIVE_SET = { ...SET, prompt_version_id: 'b0000000-0000-4000-8000-000000000001' };
const UNDECIDED = { status: 'WITHHELD', reason: 'MINIMUM_GROUP_SIZE_UNDECIDED' };
const agreement = (set: typeof SET) => ({
  ...set,
  minimum_group_size: null,
  evaluations: UNDECIDED,
  review_agreement: UNDECIDED,
  technician_confirmed: UNDECIDED,
});
const COST = {
  month: '2026-12',
  period_start: '2026-12-01T00:00:00.000Z',
  period_end: '2027-01-01T00:00:00.000Z',
  currency: 'USD',
  calls: 3,
  unpriced_calls: 0,
  input_units: 900,
  output_units: 120,
  unanswered_calls: 0,
  cost_micro_usd: 4200,
  label_reading_cost_micro_usd: 0,
  monthly_ceiling_micro_usd: 50_000_000,
};
const WITH_PENDING = {
  environment: 'staging',
  active: { ...ACTIVE_SET, ai_rollout_id: ROLLOUT, status: 'ACTIVE' },
  rollouts: [
    { ...SET, ai_rollout_id: '90000000-0000-4000-8000-000000000002', status: 'PROPOSED' },
    { ...ACTIVE_SET, ai_rollout_id: ROLLOUT, status: 'ACTIVE' },
  ],
  next_after: null,
};

describe('the AI version calls (FIX-MGMT-007 D-2)', () => {
  it('reads the rollouts and the versions together, without a key; either failing fails the read', async () => {
    const { deps, seen } = await setup([ok(LIST), ok(VERSIONS), ok(COST)]);
    const read = await readAi(deps);
    expect(read).toMatchObject({
      ok: true,
      data: {
        rollouts: LIST,
        versions: VERSIONS,
        evidence: { active: undefined, pending: undefined, cost: { state: 'read', data: COST } },
      },
    });
    // with no set there are no evaluation figures to read; the month's cost is read, with no month
    expect(
      seen.map((s) => `${s.method} ${new URL(s.url).pathname}${new URL(s.url).search}`),
    ).toEqual([
      'GET /api/v1/manage/ai-rollouts',
      'GET /api/v1/manage/ai-versions',
      'GET /api/v1/manage/ai-cost',
    ]);
    expect(seen.map(keyOf)).toEqual([undefined, undefined, undefined]);
    const failing = await setup([ok(LIST), problem(403, 'AUTH_FORBIDDEN')]);
    expect((await readAi(failing.deps)).ok).toBe(false);
  });

  it('reads the evaluation figures of the set that runs and of the proposal waiting, each by its three ids (D-16)', async () => {
    const { deps, seen } = await setup([
      ok(WITH_PENDING),
      ok(VERSIONS),
      ok(agreement(ACTIVE_SET)),
      ok(agreement(SET)),
      ok(COST),
    ]);
    const read = await readAi(deps);
    expect(read).toMatchObject({
      ok: true,
      data: {
        evidence: {
          active: { state: 'read', data: ACTIVE_SET },
          pending: { state: 'read', data: SET },
        },
      },
    });
    const calls = seen.slice(2, 4).map((s) => new URL(s.url));
    expect(calls.map((url) => url.pathname)).toEqual(
      Array(2).fill('/api/v1/manage/analytics/model-evaluation-agreement'),
    );
    expect(calls.map((url) => Object.fromEntries(url.searchParams))).toEqual([ACTIVE_SET, SET]);
    expect(seen.slice(2).map(keyOf)).toEqual([undefined, undefined, undefined]);
  });

  it('an evidence read that is refused does not fail the screen: the figures are unread, with the reference and no server prose (B9)', async () => {
    const { deps } = await setup([
      ok(WITH_PENDING),
      ok(VERSIONS),
      problem(403, 'AUTH_FORBIDDEN'),
      ok(agreement(SET)),
      problem(503, 'DATABASE_UNAVAILABLE'),
    ]);
    const read = await readAi(deps);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.data.evidence.cost).toMatchObject({ state: 'unread', why: 'unavailable' });
    // each unread read is reported with a closed state: which read and why, nothing else
    expect(unreadStates(read.data.evidence).map((unread) => unread.state)).toEqual([
      'agreement:forbidden',
      'cost:unavailable',
    ]);
    expect(read.data.evidence.active).toEqual({
      state: 'unread',
      why: 'forbidden',
      reference: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
    });
    expect(read.data.evidence.pending).toMatchObject({ state: 'read' });
    expect(JSON.stringify(read)).not.toContain('SERVER PROSE');
  });

  it('an answer that names another set than the one asked for is not shown, under the reference sent (B10)', async () => {
    const { deps, seen } = await setup([ok(agreement(SET))]);
    const read = await readAgreement(deps, ACTIVE_SET);
    expect(read).toEqual({
      state: 'unread',
      why: 'malformed',
      reference: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
    });
    expect(Object.values(seen[0]?.headers ?? {})).toContain(
      read.state === 'unread' ? read.reference : '',
    );
  });

  it('an evidence answer that is no record at all is unread and never fails or hangs the read (B15)', async () => {
    for (const body of [null, 'text', 7, [], [agreement(ACTIVE_SET)]]) {
      const { deps } = await setup([ok(WITH_PENDING), ok(VERSIONS), ok(body), ok(body), ok(body)]);
      const read = await readAi(deps);
      expect(read, JSON.stringify(body)).toMatchObject({
        ok: true,
        data: {
          evidence: {
            active: { state: 'unread', why: 'malformed' },
            pending: { state: 'unread', why: 'malformed' },
            cost: { state: 'unread', why: 'malformed' },
          },
        },
      });
    }
  });

  it("an evidence read refused for the second factor is the screen's refusal, so its gate is shown (B16)", async () => {
    const { deps } = await setup([
      ok(LIST),
      ok(VERSIONS),
      problem(403, 'AUTH_MULTI_FACTOR_REQUIRED'),
    ]);
    expect(await readAi(deps)).toMatchObject({
      ok: false,
      refusal: { id: 'second_factor', effect: 'second_factor' },
    });
  });

  it('a cost answer that is not well formed is not shown (B14)', async () => {
    const { deps } = await setup([ok({ ...COST, cost_micro_usd: -5 }), ok(COST)]);
    expect(await readCost(deps)).toMatchObject({ state: 'unread', why: 'malformed' });
    expect(await readCost(deps)).toEqual({ state: 'read', data: COST });
  });

  it('a proposal always names the active rollout read, null when none (B3)', async () => {
    const { deps, seen } = await setup([ok({}, 201), ok({}, 201), ok({}, 201)]);
    await proposeAiRollout(
      deps,
      ROLLOUT,
      { kind: 'rollout', set: SET, evidenceReference: 'EVAL-9' },
      'why',
    );
    await proposeAiRollout(deps, ROLLOUT, { kind: 'rollback', toRolloutId: ROLLOUT }, 'back');
    await proposeAiRollout(
      deps,
      null,
      { kind: 'rollout', set: SET, evidenceReference: 'EVAL-9' },
      'first',
    );
    expect(seen.map((s) => new URL(s.url).pathname)).toEqual(
      Array(3).fill('/api/v1/manage/ai-rollouts'),
    );
    expect(seen[0]?.body).toEqual({
      kind: 'rollout',
      ...SET,
      evidence_reference: 'EVAL-9',
      expected_active_rollout_id: ROLLOUT,
      reason: 'why',
    });
    expect(seen[1]?.body).toEqual({
      kind: 'rollback',
      rollback_to_rollout_id: ROLLOUT,
      expected_active_rollout_id: ROLLOUT,
      reason: 'back',
    });
    expect(seen[2]?.body).toMatchObject({ expected_active_rollout_id: null });
    for (const call of seen) expect(keyOf(call)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('a decision names the version of the proposal read', async () => {
    const { deps, seen } = await setup([ok({}), ok({})]);
    const rollout = { ai_rollout_id: ROLLOUT, version: 4 };
    await decideAiRollout(deps, 'approve', rollout, 'read the evidence');
    await decideAiRollout(deps, 'decline', rollout, 'no');
    expect(seen.map((s) => new URL(s.url).pathname)).toEqual([
      `/api/v1/manage/ai-rollouts/${ROLLOUT}/approve`,
      `/api/v1/manage/ai-rollouts/${ROLLOUT}/decline`,
    ]);
    expect(seen[0]?.body).toEqual({ expected_version: 4, reason: 'read the evidence' });
    expect(seen[1]?.body).toEqual({ expected_version: 4, reason: 'no' });
  });

  it('a registration sends the checksum, never content; the model’s provider is the one passed from the active set (AC-3, B6)', async () => {
    const { deps, seen } = await setup([ok({}, 201), ok({}, 201)]);
    await registerPrompt(
      deps,
      { key: 'diagnosis.analysis', number: '3', checksum: 'f'.repeat(64) },
      'new wording',
    );
    await registerModel(deps, 'prov', { modelKey: 'mod', label: 'L3' }, 'next label');
    expect(seen[0]?.body).toEqual({
      prompt_key: 'diagnosis.analysis',
      version_number: 3,
      content_checksum: 'f'.repeat(64),
      reason: 'new wording',
    });
    expect(seen[1]?.body).toEqual({
      provider_key: 'prov',
      model_key: 'mod',
      version_label: 'L3',
      reason: 'next label',
    });
  });

  it('a refusal is mapped, with no server prose', async () => {
    const { deps } = await setup([
      problem(409, 'DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED'),
    ]);
    const result = await proposeAiRollout(
      deps,
      ROLLOUT,
      { kind: 'rollout', set: SET, evidenceReference: 'E' },
      'why',
    );
    expect(result).toMatchObject({ ok: false, refusal: { id: 'model_switch', effect: 'keep' } });
    expect(JSON.stringify(result)).not.toContain('SERVER PROSE');
  });
});
