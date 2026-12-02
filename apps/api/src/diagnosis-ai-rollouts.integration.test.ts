import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { QueryParam } from '@fixora/platform-database';

import {
  type CallInput,
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-DIAG-011 over the real pipeline, PostgreSQL, the migrated seeds and the real Customer &
 * Identity `Authorizer`: the AI version registration and rollout routes are platform_admin only
 * (founder round 27, OD-W9-17 and OD-W9-06 A: the operations agent holds no AI permission), each
 * registration, proposal and approval is a staff power action (two factors and a sign-in within 15
 * minutes, plan D-15), a second platform administrator approves, a provider change and a model
 * version switch are refused (ADR-0016; OD-DIAG-011-01), and a refusal writes nothing.
 *
 * The homeowner, the household member and staff without the keys are cells of the Diagnosis matrix
 * (`diagnosis-matrix.integration.test.ts`). No command can make the first ACTIVE row (the first
 * rollout of an environment sets a model, OD-DIAG-011-01), so the suite seeds it with the triggers
 * off for that one statement, as the owner's mechanism would record it.
 */
const M = '/api/v1/manage';
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const REASON = 'evaluation reviewed';
const SHA = 'a'.repeat(64);
const OTHER_SHA = 'b'.repeat(64);

describe('FIX-DIAG-011: the AI version and rollout routes', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const sql = <T extends Record<string, unknown>>(
    text: string,
    params: readonly QueryParam[] = [],
  ) => a().admin.rows<T>(text, params);
  let proposer!: Principal;
  let approver!: Principal;
  let agent!: Principal;
  let proposerId!: string;
  let approverId!: string;

  async function staffWith(role: string): Promise<{ principal: Principal; userId: string }> {
    const user = await activeUser(a());
    await sql(
      `INSERT INTO identity.role_assignments (user_id, role_id, scope_type)
       SELECT $1, id, 'platform' FROM identity.roles WHERE key = $2 AND kind = 'staff' RETURNING id`,
      [user.userId, role],
    );
    return user;
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      sessions: {
        // two factors in a session begun an hour ago, signed in an hour ago: past the 15 minutes
        'not-recent': {
          authenticatedAt: minutes(60),
          factors: ['email_code', 'totp'],
          emailVerified: false,
          sessionStartedAt: minutes(60),
        },
      },
    });
    // the real Customer & Identity Authorizer over the migrated seeds (no test authoriser)
    a().authorizer.useReal();
    ({ principal: proposer, userId: proposerId } = await staffWith('platform_admin'));
    ({ principal: approver, userId: approverId } = await staffWith('platform_admin'));
    ({ principal: agent } = await staffWith('ops_agent'));
  });
  afterAll(async () => {
    await api?.close();
  });

  const post = (operationId: string, path: string, principal: Principal, body: unknown) =>
    a().call({ operationId, method: 'POST', path, principal, body } satisfies CallInput);
  const get = (operationId: string, path: string, principal: Principal) =>
    a().call({ operationId, method: 'GET', path, principal });

  /** What a refusal must leave as it was: the version tables, the rollouts and the audit rows. */
  async function counts(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const table of [
      'diagnosis.model_versions',
      'diagnosis.prompt_versions',
      'diagnosis.rule_versions',
      'diagnosis.ai_rollouts',
      'platform.audit_events',
    ]) {
      const [row] = await sql<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`);
      out[table] = Number(row?.n ?? '0');
    }
    return out;
  }
  async function refusedWithoutWriting(
    work: () => Promise<CallResult>,
    status: number,
    code: string,
  ): Promise<void> {
    const before = await counts();
    const result = await work();
    expect([result.status, result.code], JSON.stringify(result.body)).toEqual([status, code]);
    expect(await counts()).toEqual(before);
  }

  async function registerSet(principal: Principal, checksum = SHA) {
    const suffix = randomUUID().slice(0, 8);
    const model = await post('registerModelVersion', `${M}/ai-versions/models`, principal, {
      provider_key: 'fixture-provider',
      model_key: `fixture-model-${suffix}`,
      version_label: '1',
      reason: REASON,
    });
    const prompt = await post('registerPromptVersion', `${M}/ai-versions/prompts`, principal, {
      prompt_key: `fixture-prompt-${suffix}`,
      version_number: 1,
      content_checksum: checksum,
      reason: REASON,
    });
    const rule = await post('registerRuleVersion', `${M}/ai-versions/rules`, principal, {
      rule_key: `fixture-rule-${suffix}`,
      version_number: 1,
      content_checksum: SHA,
      reason: REASON,
    });
    for (const result of [model, prompt, rule]) {
      expect(result.status, JSON.stringify(result.body)).toBe(201);
    }
    const version = (result: CallResult) => result.data.version as Record<string, unknown>;
    return {
      model_version_id: String(version(model).model_version_id),
      prompt_version_id: String(version(prompt).prompt_version_id),
      rule_version_id: String(version(rule).rule_version_id),
    };
  }

  /** The ACTIVE row the owner's mechanism would record (OD-DIAG-011-01); triggers off for it only. */
  async function seedActive(set: Awaited<ReturnType<typeof registerSet>>): Promise<string> {
    const id = randomUUID();
    const literal = (value: string): string => {
      if (!/^[0-9a-f-]{36}$/.test(value)) throw new Error('not a uuid');
      return `'${value}'`;
    };
    await sql(
      `DO $$ BEGIN
         SET LOCAL session_replication_role = replica;
         UPDATE diagnosis.ai_rollouts SET status = 'SUPERSEDED', superseded_at = now(),
                version = version + 1
          WHERE environment = 'development' AND status = 'ACTIVE';
         DELETE FROM diagnosis.ai_rollouts WHERE status = 'PROPOSED';
         INSERT INTO diagnosis.ai_rollouts
           (id, environment, kind, model_version_id, prompt_version_id, rule_version_id,
            evidence_reference, status, proposed_by, proposed_at, decided_by, decided_at, version)
         VALUES (${literal(id)}, 'development', 'ROLLOUT', ${literal(set.model_version_id)},
                 ${literal(set.prompt_version_id)}, ${literal(set.rule_version_id)}, 'EVAL-SEED',
                 'ACTIVE', ${literal(randomUUID())}, now() - interval '2 hours',
                 ${literal(randomUUID())}, now() - interval '1 hour', 2);
       END $$`,
    );
    return id;
  }

  const rollout = (set: Record<string, string>, expected: string | null) => ({
    kind: 'rollout',
    ...set,
    evidence_reference: 'EVAL-2026-12-01#1',
    expected_active_rollout_id: expected,
    reason: REASON,
  });

  test('the operations agent holds no AI permission: every route is 403 and writes nothing', async () => {
    const id = randomUUID();
    const calls: (() => Promise<CallResult>)[] = [
      () =>
        post('registerModelVersion', `${M}/ai-versions/models`, agent, {
          provider_key: 'fixture-provider',
          model_key: 'fixture-model',
          version_label: '1',
          reason: REASON,
        }),
      () =>
        post('registerPromptVersion', `${M}/ai-versions/prompts`, agent, {
          prompt_key: 'fixture-prompt',
          version_number: 1,
          content_checksum: SHA,
          reason: REASON,
        }),
      () =>
        post('registerRuleVersion', `${M}/ai-versions/rules`, agent, {
          rule_key: 'fixture-rule',
          version_number: 1,
          content_checksum: SHA,
          reason: REASON,
        }),
      () => get('listAiVersions', `${M}/ai-versions`, agent),
      () => get('listAiRollouts', `${M}/ai-rollouts`, agent),
      () =>
        post(
          'proposeAiRollout',
          `${M}/ai-rollouts`,
          agent,
          rollout(
            {
              model_version_id: randomUUID(),
              prompt_version_id: randomUUID(),
              rule_version_id: randomUUID(),
            },
            null,
          ),
        ),
      () =>
        post('approveAiRollout', `${M}/ai-rollouts/${id}/approve`, agent, {
          expected_version: 1,
          reason: REASON,
        }),
      () =>
        post('declineAiRollout', `${M}/ai-rollouts/${id}/decline`, agent, {
          expected_version: 1,
          reason: REASON,
        }),
    ];
    for (const work of calls) await refusedWithoutWriting(work, 403, 'AUTH_FORBIDDEN');
  });

  test('registration, proposal and approval need a sign-in within 15 minutes; a decline does not', async () => {
    const stale = sessionAs(proposer, 'not-recent');
    await refusedWithoutWriting(
      () =>
        post('registerRuleVersion', `${M}/ai-versions/rules`, stale, {
          rule_key: 'fixture-rule',
          version_number: 1,
          content_checksum: SHA,
          reason: REASON,
        }),
      401,
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    );
    await refusedWithoutWriting(
      () =>
        post(
          'proposeAiRollout',
          `${M}/ai-rollouts`,
          stale,
          rollout(
            {
              model_version_id: randomUUID(),
              prompt_version_id: randomUUID(),
              rule_version_id: randomUUID(),
            },
            null,
          ),
        ),
      401,
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    );
    await refusedWithoutWriting(
      () =>
        post('approveAiRollout', `${M}/ai-rollouts/${randomUUID()}/approve`, stale, {
          expected_version: 1,
          reason: REASON,
        }),
      401,
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    );
    // the decline reaches the domain (an unknown rollout), so the old sign-in was accepted
    const declined = await post(
      'declineAiRollout',
      `${M}/ai-rollouts/${randomUUID()}/decline`,
      stale,
      {
        expected_version: 1,
        reason: REASON,
      },
    );
    expect(declined.code).toBe('DIAGNOSIS_AI_ROLLOUT_NOT_FOUND');
  });

  test('a registration is idempotent: 201, then 200 with the same record and no second audit row', async () => {
    const body = {
      prompt_key: `fixture-prompt-${randomUUID().slice(0, 8)}`,
      version_number: 1,
      content_checksum: SHA,
      reason: REASON,
    };
    const first = await post('registerPromptVersion', `${M}/ai-versions/prompts`, proposer, body);
    expect(first.status).toBe(201);
    const before = await counts();
    const again = await post('registerPromptVersion', `${M}/ai-versions/prompts`, proposer, body);
    expect(again.status).toBe(200);
    expect(again.data).toEqual({ ...first.data, created: false });
    expect(await counts()).toEqual(before);
    await refusedWithoutWriting(
      () =>
        post('registerPromptVersion', `${M}/ai-versions/prompts`, proposer, {
          ...body,
          content_checksum: OTHER_SHA,
        }),
      409,
      'DIAGNOSIS_VERSION_RECORD_CONFLICT',
    );
  });

  test('a provider change is not a rollout (ADR-0016): another provider than the active set is refused', async () => {
    await seedActive(await registerSet(proposer));
    await refusedWithoutWriting(
      () =>
        post('registerModelVersion', `${M}/ai-versions/models`, proposer, {
          provider_key: 'another-provider',
          model_key: 'fixture-model',
          version_label: '1',
          reason: REASON,
        }),
      422,
      'DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT',
    );
  });

  test('the first rollout and a model version switch need the owner and are refused (OD-DIAG-011-01)', async () => {
    await sql(
      `DO $$ BEGIN SET LOCAL session_replication_role = replica; DELETE FROM diagnosis.ai_rollouts; END $$`,
    );
    const set = await registerSet(proposer);
    await refusedWithoutWriting(
      () => post('proposeAiRollout', `${M}/ai-rollouts`, proposer, rollout(set, null)),
      409,
      'DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED',
    );
    const activeId = await seedActive(set);
    const other = await registerSet(proposer);
    await refusedWithoutWriting(
      () =>
        post(
          'proposeAiRollout',
          `${M}/ai-rollouts`,
          proposer,
          rollout({ ...set, model_version_id: other.model_version_id }, activeId),
        ),
      409,
      'DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED',
    );
  });

  test('a prompt change: one administrator proposes, the same one cannot approve, another does', async () => {
    const set = await registerSet(proposer);
    const activeId = await seedActive(set);
    const next = await registerSet(proposer, OTHER_SHA);

    // proposed against an active set that is not the one read: stale
    await refusedWithoutWriting(
      () =>
        post(
          'proposeAiRollout',
          `${M}/ai-rollouts`,
          proposer,
          rollout({ ...set, prompt_version_id: next.prompt_version_id }, randomUUID()),
        ),
      409,
      'DIAGNOSIS_AI_ROLLOUT_STALE',
    );
    const proposed = await post(
      'proposeAiRollout',
      `${M}/ai-rollouts`,
      proposer,
      rollout({ ...set, prompt_version_id: next.prompt_version_id }, activeId),
    );
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    expect(proposed.data).toMatchObject({ status: 'PROPOSED', base_rollout_id: activeId });
    const id = String(proposed.data.ai_rollout_id);

    await refusedWithoutWriting(
      () =>
        post('approveAiRollout', `${M}/ai-rollouts/${id}/approve`, proposer, {
          expected_version: 1,
          reason: REASON,
        }),
      409,
      'DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED',
    );
    await refusedWithoutWriting(
      () =>
        post('approveAiRollout', `${M}/ai-rollouts/${id}/approve`, approver, {
          expected_version: 5,
          reason: REASON,
        }),
      409,
      'VERSION_CONFLICT',
    );
    const approved = await post('approveAiRollout', `${M}/ai-rollouts/${id}/approve`, approver, {
      expected_version: 1,
      reason: REASON,
    });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.data).toMatchObject({ status: 'ACTIVE', decided_by: approverId, version: 2 });

    const read = await get('listAiRollouts', `${M}/ai-rollouts`, approver);
    expect(read.status).toBe(200);
    expect((read.data.active as Record<string, unknown>).ai_rollout_id).toBe(id);
    const audited = await sql<{ action: string; actor_id: string; reason: string }>(
      `SELECT action, actor_id, reason FROM platform.audit_events
        WHERE resource_id = $1 ORDER BY occurred_at`,
      [id],
    );
    expect(audited.map((row) => [row.action, row.actor_id, row.reason])).toEqual([
      ['ai-rollout.propose', proposerId, REASON],
      ['ai-rollout.approve', approverId, REASON],
    ]);
  });

  test('review M-1: a proposer whose platform_admin was revoked cannot have the proposal approved; it stays for a decline', async () => {
    const former = await staffWith('platform_admin');
    const set = await registerSet(former.principal);
    const activeId = await seedActive(set);
    const next = await registerSet(former.principal, OTHER_SHA);
    const proposed = await post(
      'proposeAiRollout',
      `${M}/ai-rollouts`,
      former.principal,
      rollout({ ...set, prompt_version_id: next.prompt_version_id }, activeId),
    );
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    const id = String(proposed.data.ai_rollout_id);
    // the proposer's staff role ends (as an approved revocation would end it)
    await sql(
      `UPDATE identity.role_assignments SET revoked_at = now()
        WHERE user_id = $1 AND revoked_at IS NULL
          AND role_id = (SELECT id FROM identity.roles WHERE key = 'platform_admin')`,
      [former.userId],
    );
    await refusedWithoutWriting(
      () =>
        post('approveAiRollout', `${M}/ai-rollouts/${id}/approve`, approver, {
          expected_version: 1,
          reason: REASON,
        }),
      409,
      'DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE',
    );
    const [row] = await sql<{ status: string }>(
      'SELECT status FROM diagnosis.ai_rollouts WHERE id = $1',
      [id],
    );
    expect(row?.status).toBe('PROPOSED');
    const declined = await post('declineAiRollout', `${M}/ai-rollouts/${id}/decline`, approver, {
      expected_version: 1,
      reason: REASON,
    });
    expect([declined.status, declined.data.status]).toEqual([200, 'DECLINED']);
  });
});
