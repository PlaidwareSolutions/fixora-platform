import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, QueryParam, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  AI_ROLLOUT_ENVIRONMENTS,
  AI_WORKER_KEY,
  type AiRolloutEnvironment,
  type DiagnosisApplication,
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
} from '../../contracts/application.js';
import {
  AI_PURPOSES,
  AI_ROLLOUT_KINDS,
  AI_ROLLOUT_STATUSES,
} from '../../domain/value-objects/ai-rollout.js';
import {
  OTHER_SHA,
  SHA,
  type TestHandle,
  appRejection,
  closeTestDatabase,
  constraintOf,
  newId,
  openTestDatabase,
  rejection,
  testOutbox,
} from '../../infrastructure/repositories/diagnosis.test-support.js';
import { versionRecordRepository } from '../../infrastructure/repositories/version-repository.js';

/**
 * FIX-DIAG-011 on a real PostgreSQL, through the commands and the table: version registration
 * (idempotent on the unique keys of migration 0021, audited once), the rollout record (one active
 * set per environment, a second person approves, a rollback is a new record) and the refusals of
 * founder round 27 (OD-W9-17): a provider change is not a rollout (ADR-0016), a model version switch
 * needs the owner's approval, which no mechanism records yet (OD-DIAG-011-01), so it is refused.
 *
 * Because every model switch is refused, including the first rollout of an environment, no command
 * can make the first ACTIVE row. The suite seeds one with the triggers off for its own transaction
 * (`session_replication_role = replica`, superuser on the dedicated test database only), exactly
 * as the owner's mechanism would record it, and clears the table the same way before each test.
 */
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const user = (id: string) => ({ type: 'user', userId: id }) as const;
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
const REASON = 'evaluation reviewed';

describe('FIX-DIAG-011: AI versions and the rollout record', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  // review M-1: the staff-grant port the API binds over Customer & Identity; here, who has lost it
  const lostGrant = { approvers: new Set<string>(), proposers: new Set<string>() };
  const grantChecks: string[] = [];
  const rolloutStaffGrants = {
    lockApproverGrant: (_tx: Transaction, userId: string) => {
      grantChecks.push(`decide:${userId}`);
      return Promise.resolve(!lostGrant.approvers.has(userId));
    },
    proposerStillEligible: (_tx: Transaction, userId: string) => {
      grantChecks.push(`propose:${userId}`);
      return Promise.resolve(!lostGrant.proposers.has(userId));
    },
  };
  const make = (
    environment: AiRolloutEnvironment | undefined,
    grants: typeof rolloutStaffGrants | null = rolloutStaffGrants,
  ): DiagnosisApplication =>
    createDiagnosisApplication({
      database: db(),
      outbox: testOutbox(),
      logger: createLogger({ identity, sink: createMemorySink(), level: 'debug' }),
      telemetry: createTelemetry({ identity, exporter: createMemoryExporter() }),
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null, approvedSafetyGuidance: [] },
        mediaLimits: null,
      },
      consent: createStaticMediaConsent(),
      safety: createStaticSafetyPolicy(),
      objectStore: createMemoryObjectStore(),
      audit: (tx, input) => recordAuditEvent(tx, input),
      ...(environment === undefined ? {} : { environment }),
      ...(grants === null ? {} : { rolloutStaffGrants: grants }),
    });
  let app!: DiagnosisApplication;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  const actions = async (actorId: string): Promise<string[]> =>
    (await readAuditEvents(db(), { actorId })).map((row) => row.action);
  const statusOf = async (id: string): Promise<string | undefined> =>
    inTx(async (tx) => {
      const result = await tx.query<{ status: string }>(
        'SELECT status FROM diagnosis.ai_rollouts WHERE id = $1',
        [id],
      );
      return result.rows[0]?.status;
    });

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    app = make('development');
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });
  beforeEach(async () => {
    await inTx(async (tx) => {
      await tx.query('SET LOCAL session_replication_role = replica');
      await tx.query('DELETE FROM diagnosis.ai_rollouts');
    });
  });

  // ---- fixtures -------------------------------------------------------------------------------

  interface VersionSet {
    readonly model_version_id: string;
    readonly prompt_version_id: string;
    readonly rule_version_id: string;
  }

  async function registerSet(
    admin: string,
    fields: { readonly modelKey?: string; readonly checksum?: string } = {},
  ): Promise<VersionSet> {
    const suffix = newId().slice(0, 8);
    const model = await inTx((tx) =>
      app.commands.registerModelVersion(tx, {
        actor: user(admin),
        body: {
          provider_key: 'fixture-provider',
          model_key: fields.modelKey ?? `fixture-model-${suffix}`,
          version_label: '1',
          reason: REASON,
        },
      }),
    );
    const prompt = await inTx((tx) =>
      app.commands.registerPromptVersion(tx, {
        actor: user(admin),
        body: {
          prompt_key: `fixture-prompt-${suffix}`,
          version_number: 1,
          content_checksum: fields.checksum ?? SHA,
          reason: REASON,
        },
      }),
    );
    const rule = await inTx((tx) =>
      app.commands.registerRuleVersion(tx, {
        actor: user(admin),
        body: {
          rule_key: `fixture-rule-${suffix}`,
          version_number: 1,
          content_checksum: SHA,
          reason: REASON,
        },
      }),
    );
    return {
      model_version_id: model.data.version.model_version_id,
      prompt_version_id: prompt.data.version.prompt_version_id,
      rule_version_id: rule.data.version.rule_version_id,
    };
  }

  /** A prompt version alone, so a set differs from another in its prompt only. */
  async function registerPrompt(admin: string): Promise<string> {
    const out = await inTx((tx) =>
      app.commands.registerPromptVersion(tx, {
        actor: user(admin),
        body: {
          prompt_key: `fixture-prompt-${newId().slice(0, 8)}`,
          version_number: 1,
          content_checksum: OTHER_SHA,
          reason: REASON,
        },
      }),
    );
    return out.data.version.prompt_version_id;
  }

  /** The ACTIVE row the owner's mechanism would record (OD-DIAG-011-01), triggers off. */
  async function seedActive(
    set: VersionSet,
    environment: AiRolloutEnvironment = 'development',
    purpose: 'DIAGNOSIS' | 'LABEL_READING' = 'DIAGNOSIS',
  ): Promise<string> {
    return inTx(async (tx) => {
      await tx.query('SET LOCAL session_replication_role = replica');
      const result = await tx.query<{ id: string }>(
        `INSERT INTO diagnosis.ai_rollouts
           (environment, kind, model_version_id, prompt_version_id, rule_version_id,
            evidence_reference, status, proposed_by, proposed_at, decided_by, decided_at, version,
            purpose)
         VALUES ($1, 'ROLLOUT', $2, $3, $4, 'EVAL-SEED', 'ACTIVE', $5, now() - interval '2 hours',
                 $6, now() - interval '1 hour', 2, $7)
         RETURNING id`,
        [
          environment,
          set.model_version_id,
          set.prompt_version_id,
          set.rule_version_id,
          newId(),
          newId(),
          purpose,
        ],
      );
      const id = result.rows[0]?.id;
      if (id === undefined) throw new Error('no seeded row');
      return id;
    });
  }

  const propose = (actor: string, body: Record<string, unknown>) =>
    inTx((tx) => app.commands.proposeAiRollout(tx, { actor: user(actor), body }));
  const rolloutBody = (set: VersionSet, expected: string | null) => ({
    kind: 'rollout',
    ...set,
    evidence_reference: 'EVAL-2026-12-01#1',
    expected_active_rollout_id: expected,
    reason: REASON,
  });
  const approve = (actor: string, rolloutId: string, version = 1) =>
    inTx((tx) =>
      app.commands.approveAiRollout(tx, {
        actor: user(actor),
        rolloutId,
        body: { expected_version: version, reason: REASON },
      }),
    );
  const decline = (actor: string, rolloutId: string, version = 1) =>
    inTx((tx) =>
      app.commands.declineAiRollout(tx, {
        actor: user(actor),
        rolloutId,
        body: { expected_version: version, reason: REASON },
      }),
    );

  // ---- the vocabularies equal the table -----------------------------------------------------

  test('AC-1: the environments, kinds and statuses are the CHECK constraints of the table', async () => {
    const checks = await inTx(async (tx) => {
      const result = await tx.query<{ name: string; definition: string }>(
        `SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
          WHERE conrelid = 'diagnosis.ai_rollouts'::regclass AND contype = 'c'`,
      );
      return new Map(result.rows.map((row) => [row.name, row.definition]));
    });
    const literals = (name: string): string[] =>
      [...(checks.get(name) ?? '').matchAll(/'([A-Za-z_]+)'::text/g)].map((m) => m[1] ?? '');
    expect(literals('ai_rollouts_environment_check').sort()).toEqual(
      [...AI_ROLLOUT_ENVIRONMENTS].sort(),
    );
    expect(literals('ai_rollouts_purpose_check').sort()).toEqual([...AI_PURPOSES].sort());
    expect(literals('ai_rollouts_kind_check').sort()).toEqual([...AI_ROLLOUT_KINDS].sort());
    expect(literals('ai_rollouts_status_check').sort()).toEqual([...AI_ROLLOUT_STATUSES].sort());
  });

  // ---- FIX-DIAG-013: a record of its own for label reading ----------------------------------

  describe('the purpose of a rollout (FIX-DIAG-013)', () => {
    const sameModel = async (admin: string, set: VersionSet): Promise<VersionSet> => ({
      ...set,
      prompt_version_id: await registerPrompt(admin),
    });

    test('diagnosis and label reading each have their own active set, proposal and history', async () => {
      const admin = newId();
      const [forCases, forLabels] = [await registerSet(admin), await registerSet(admin)];
      const cases = await seedActive(forCases);
      const labels = await seedActive(forLabels, 'development', 'LABEL_READING');
      const caseProposal = await propose(
        admin,
        rolloutBody(await sameModel(admin, forCases), cases),
      );
      const nextLabels = await sameModel(admin, forLabels);
      const labelProposal = await propose(admin, {
        ...rolloutBody(nextLabels, labels),
        purpose: 'label_reading',
      });
      expect([caseProposal.data.purpose, labelProposal.data.purpose]).toEqual([
        'DIAGNOSIS',
        'LABEL_READING',
      ]);

      const second = newId();
      const approved = await approve(second, labelProposal.data.ai_rollout_id);
      expect(approved.data).toMatchObject({ status: 'ACTIVE', purpose: 'LABEL_READING' });
      expect(await statusOf(labels)).toBe('SUPERSEDED');
      // the diagnosis side did not move, and its worker reads its own set only
      expect(await statusOf(cases)).toBe('ACTIVE');
      expect(await statusOf(caseProposal.data.ai_rollout_id)).toBe('PROPOSED');
      expect((await app.queries.getActiveAiRollout({ actor: worker }))?.ai_rollout_id).toBe(cases);
      const list = async (purpose?: string) => {
        const answer = await app.queries.listAiRollouts(purpose === undefined ? {} : { purpose });
        return [
          answer.purpose,
          answer.active?.ai_rollout_id,
          answer.rollouts.map((row) => row.ai_rollout_id).sort(),
        ];
      };
      const ofCases = ['DIAGNOSIS', cases, [cases, caseProposal.data.ai_rollout_id].sort()];
      expect(await list()).toEqual(ofCases);
      expect(await list('diagnosis')).toEqual(ofCases);
      const labelNow = labelProposal.data.ai_rollout_id;
      expect(await list('label_reading')).toEqual([
        'LABEL_READING',
        labelNow,
        [labels, labelNow].sort(),
      ]);

      // a rollback stays within its purpose
      const back = (purpose?: string) =>
        propose(admin, {
          kind: 'rollback',
          rollback_to_rollout_id: labels,
          expected_active_rollout_id: purpose === undefined ? cases : labelNow,
          reason: REASON,
          ...(purpose === undefined ? {} : { purpose }),
        });
      expect((await appRejection(back())).code).toBe('DIAGNOSIS_AI_ROLLOUT_NOT_FOUND');
      expect((await back('label_reading')).data).toMatchObject({
        kind: 'ROLLBACK',
        purpose: 'LABEL_READING',
      });
    });

    test('a purpose outside the list is refused; with no active label set none can be activated yet', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      await seedActive(set);
      const invalid = await appRejection(
        propose(admin, { ...rolloutBody(set, null), purpose: 'marketing' }),
      );
      expect([invalid.code, invalid.details]).toEqual([
        'DIAGNOSIS_REQUEST_INVALID',
        expect.objectContaining({ fields: ['purpose'] }),
      ]);
      expect(
        (await appRejection(app.queries.listAiRollouts({ purpose: 'LABEL_READING' }))).code,
      ).toBe('DIAGNOSIS_REQUEST_INVALID');
      // the active diagnosis set is no base for label reading: this is a first rollout, a model switch
      const first = await appRejection(
        propose(admin, { ...rolloutBody(set, null), purpose: 'label_reading' }),
      );
      expect(first.code).toBe('DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED');
    });

    test('the table refuses a purpose that changes, and a base of the other purpose', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      const cases = await seedActive(set);
      const id = newId();
      await inTx((tx) =>
        tx.query(
          `INSERT INTO diagnosis.ai_rollouts (id, environment, purpose, kind, model_version_id,
             prompt_version_id, rule_version_id, base_rollout_id, evidence_reference, proposed_by)
           VALUES ($1, 'development', 'LABEL_READING', 'ROLLOUT', $2, $3, $4, $5, 'EVAL-1', $6)`,
          [id, set.model_version_id, set.prompt_version_id, set.rule_version_id, cases, admin],
        ),
      );
      const moved = await rejection(
        inTx((tx) =>
          tx.query("UPDATE diagnosis.ai_rollouts SET purpose = 'DIAGNOSIS' WHERE id = $1", [id]),
        ),
      );
      expect(constraintOf(moved)).toBe('ai_rollouts_identity_fixed');
      await inTx((tx) =>
        tx.query(
          "UPDATE diagnosis.ai_rollouts SET status = 'SUPERSEDED', superseded_at = now(), version = 3 WHERE id = $1",
          [cases],
        ),
      );
      const activated = await rejection(
        inTx((tx) =>
          tx.query(
            "UPDATE diagnosis.ai_rollouts SET status = 'ACTIVE', decided_by = $2, decided_at = now(), version = 2 WHERE id = $1",
            [id, newId()],
          ),
        ),
      );
      expect(constraintOf(activated)).toBe('ai_rollouts_stale_base');
    });
  });

  // ---- version registration ----------------------------------------------------------------

  describe('version registration', () => {
    test('is idempotent on its unique key and audited once, with the reason', async () => {
      const admin = newId();
      const body = {
        provider_key: 'fixture-provider',
        model_key: `fixture-model-${newId().slice(0, 8)}`,
        version_label: '1',
        reason: REASON,
      };
      const first = await inTx((tx) =>
        app.commands.registerModelVersion(tx, { actor: user(admin), body }),
      );
      const again = await inTx((tx) =>
        app.commands.registerModelVersion(tx, { actor: user(admin), body }),
      );
      expect(first.data.created).toBe(true);
      expect(again.data.created).toBe(false);
      expect(again.data.version.model_version_id).toBe(first.data.version.model_version_id);
      const rows = await readAuditEvents(db(), { actorId: admin });
      expect(rows.map((row) => row.action)).toEqual(['ai-version.model.register']);
      expect(rows[0]?.reason).toBe(REASON);
    });

    test('a prompt or rule key and number with another checksum is a conflict, and nothing is audited', async () => {
      const admin = newId();
      const key = `fixture-prompt-${newId().slice(0, 8)}`;
      const body = { prompt_key: key, version_number: 1, content_checksum: SHA, reason: REASON };
      await inTx((tx) => app.commands.registerPromptVersion(tx, { actor: user(admin), body }));
      const other = newId();
      const refused = await appRejection(
        inTx((tx) =>
          app.commands.registerPromptVersion(tx, {
            actor: user(other),
            body: { ...body, content_checksum: OTHER_SHA },
          }),
        ),
      );
      expect(refused.code).toBe('DIAGNOSIS_VERSION_RECORD_CONFLICT');
      expect(await actions(other)).toEqual([]);
    });

    test('a model version of another provider than the active set is refused: a provider change is not a rollout (ADR-0016)', async () => {
      await seedActive(await registerSet(newId()));
      const admin = newId();
      const body = {
        provider_key: 'another-provider',
        model_key: 'fixture-model',
        version_label: '1',
        reason: REASON,
      };
      const refused = await appRejection(
        inTx((tx) => app.commands.registerModelVersion(tx, { actor: user(admin), body })),
      );
      expect(refused.code).toBe('DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT');
      expect(await actions(admin)).toEqual([]);
      // the provider of the active set is accepted (the domain itself names no vendor)
      const same = await inTx((tx) =>
        app.commands.registerModelVersion(tx, {
          actor: user(admin),
          body: {
            ...body,
            provider_key: 'fixture-provider',
            model_key: `m-${newId().slice(0, 8)}`,
          },
        }),
      );
      expect(same.data.created).toBe(true);
    });

    test('a registration without a reason is refused', async () => {
      const refused = await appRejection(
        inTx((tx) =>
          app.commands.registerRuleVersion(tx, {
            actor: user(newId()),
            body: {
              rule_key: 'fixture-rule',
              version_number: 1,
              content_checksum: SHA,
              reason: ' ',
            },
          }),
        ),
      );
      expect(refused.code).toBe('DIAGNOSIS_REASON_REQUIRED');
    });

    test('the versions read lists what was registered, newest first, with no content', async () => {
      const set = await registerSet(newId());
      const listed = await app.queries.listAiVersions();
      expect(listed.models[0]?.model_version_id).toBe(set.model_version_id);
      expect(listed.prompts[0]?.prompt_version_id).toBe(set.prompt_version_id);
      expect(listed.rules[0]?.rule_version_id).toBe(set.rule_version_id);
    });
  });

  // ---- the rollout record ------------------------------------------------------------------

  describe('the rollout record', () => {
    test('OD-DIAG-011-01: the first rollout of an environment sets a model, and is refused', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      const refused = await appRejection(propose(admin, rolloutBody(set, null)));
      expect(refused.code).toBe('DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED');
      expect((await app.queries.listAiRollouts()).rollouts).toEqual([]);
    });

    test('a prompt change is proposed by one administrator and activated by another (OD-W9-17)', async () => {
      const proposer = newId();
      const approver = newId();
      const set = await registerSet(proposer);
      const activeId = await seedActive(set);
      const next = { ...set, prompt_version_id: await registerPrompt(proposer) };

      const proposed = await propose(proposer, rolloutBody(next, activeId));
      expect(proposed.data).toMatchObject({
        status: 'PROPOSED',
        kind: 'ROLLOUT',
        environment: 'development',
        base_rollout_id: activeId,
        proposed_by: proposer,
        version: 1,
      });
      const id = proposed.data.ai_rollout_id;

      // the proposer cannot approve their own proposal
      const own = await appRejection(approve(proposer, id));
      expect(own.code).toBe('DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED');
      // a stale version is a conflict, with the current version
      const stale = await appRejection(approve(approver, id, 7));
      expect(stale.code).toBe('VERSION_CONFLICT');
      expect(stale.details).toMatchObject({ current_version: 1 });
      expect(await statusOf(id)).toBe('PROPOSED');

      const approved = await approve(approver, id);
      expect(approved.data).toMatchObject({ status: 'ACTIVE', decided_by: approver, version: 2 });
      expect(await statusOf(activeId)).toBe('SUPERSEDED');

      const read = await app.queries.listAiRollouts();
      expect(read.environment).toBe('development');
      expect(read.active?.ai_rollout_id).toBe(id);
      expect(read.rollouts.map((r) => r.ai_rollout_id)).toEqual([id, activeId]);

      // audited: the proposal by the proposer, the approval by the approver, with what it replaced
      expect(await actions(proposer)).toContain('ai-rollout.propose');
      const approval = (await readAuditEvents(db(), { actorId: approver })).find(
        (row) => row.action === 'ai-rollout.approve',
      );
      expect(approval?.before_summary).toEqual({ active_rollout_id: activeId });
      expect(approval?.reason).toBe(REASON);

      // an approved proposal cannot be decided again
      const again = await appRejection(approve(newId(), id, 2));
      expect(again.code).toBe('DIAGNOSIS_AI_ROLLOUT_DECIDED');
    });

    test('one proposal at a time per environment', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      const activeId = await seedActive(set);
      await propose(
        admin,
        rolloutBody({ ...set, prompt_version_id: await registerPrompt(admin) }, activeId),
      );
      const second = await appRejection(
        propose(
          admin,
          rolloutBody({ ...set, prompt_version_id: await registerPrompt(admin) }, activeId),
        ),
      );
      expect(second.code).toBe('DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED');
    });

    test('a proposal against an active set that is no longer active is stale', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      await seedActive(set);
      const next = { ...set, prompt_version_id: await registerPrompt(admin) };
      const refused = await appRejection(propose(admin, rolloutBody(next, newId())));
      expect(refused.code).toBe('DIAGNOSIS_AI_ROLLOUT_STALE');
      const none = await appRejection(propose(admin, rolloutBody(next, null)));
      expect(none.code).toBe('DIAGNOSIS_AI_ROLLOUT_STALE');
    });

    test('an approval after the active set moved is stale, and activates nothing', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      const activeId = await seedActive(set);
      const proposed = await propose(
        admin,
        rolloutBody({ ...set, prompt_version_id: await registerPrompt(admin) }, activeId),
      );
      // the active set changes under the proposal (as another environment's owner mechanism might)
      await inTx(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query(
          `UPDATE diagnosis.ai_rollouts SET status = 'SUPERSEDED', superseded_at = now(), version = 3
            WHERE id = $1`,
          [activeId],
        );
      });
      await seedActive(set);
      const refused = await appRejection(approve(newId(), proposed.data.ai_rollout_id));
      expect(refused.code).toBe('DIAGNOSIS_AI_ROLLOUT_STALE');
      expect(await statusOf(proposed.data.ai_rollout_id)).toBe('PROPOSED');
    });

    test('a model version switch is refused (OD-W9-17, OD-DIAG-011-01)', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      const activeId = await seedActive(set);
      const other = await registerSet(admin);
      const refused = await appRejection(
        propose(admin, rolloutBody({ ...set, model_version_id: other.model_version_id }, activeId)),
      );
      expect(refused.code).toBe('DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED');
    });

    test('a set whose model is of another provider is refused: not a rollout (ADR-0016)', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      const activeId = await seedActive(set);
      // registered past the command (which refuses it), as an older record might be
      const foreign = await inTx((tx) =>
        versionRecordRepository.registerModelVersion(tx, {
          providerKey: 'another-provider',
          modelKey: `fixture-model-${newId().slice(0, 8)}`,
          versionLabel: '1',
        }),
      );
      const refused = await appRejection(
        propose(admin, rolloutBody({ ...set, model_version_id: foreign.id }, activeId)),
      );
      expect(refused.code).toBe('DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT');
    });

    test('a proposal equal to the active set is refused, and an unknown version is not found', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      const activeId = await seedActive(set);
      expect((await appRejection(propose(admin, rolloutBody(set, activeId)))).code).toBe(
        'DIAGNOSIS_AI_ROLLOUT_NO_CHANGE',
      );
      expect(
        (
          await appRejection(
            propose(admin, rolloutBody({ ...set, rule_version_id: newId() }, activeId)),
          )
        ).code,
      ).toBe('DIAGNOSIS_AI_VERSION_NOT_FOUND');
    });

    test('a rollback is a new governed record that restores a superseded set', async () => {
      const admin = newId();
      const approver = newId();
      const set = await registerSet(admin);
      const firstId = await seedActive(set);
      const next = { ...set, prompt_version_id: await registerPrompt(admin) };
      const proposed = await propose(admin, rolloutBody(next, firstId));
      await approve(approver, proposed.data.ai_rollout_id);

      // the active row cannot be the target, and an unknown one is not found
      const active = await appRejection(
        propose(admin, {
          kind: 'rollback',
          rollback_to_rollout_id: proposed.data.ai_rollout_id,
          expected_active_rollout_id: proposed.data.ai_rollout_id,
          reason: REASON,
        }),
      );
      expect(active.code).toBe('DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID');
      const unknown = await appRejection(
        propose(admin, {
          kind: 'rollback',
          rollback_to_rollout_id: newId(),
          expected_active_rollout_id: proposed.data.ai_rollout_id,
          reason: REASON,
        }),
      );
      expect(unknown.code).toBe('DIAGNOSIS_AI_ROLLOUT_NOT_FOUND');

      const rollback = await propose(admin, {
        kind: 'rollback',
        rollback_to_rollout_id: firstId,
        expected_active_rollout_id: proposed.data.ai_rollout_id,
        reason: REASON,
      });
      expect(rollback.data).toMatchObject({
        kind: 'ROLLBACK',
        status: 'PROPOSED',
        rollback_of_rollout_id: firstId,
        prompt_version_id: set.prompt_version_id,
        evidence_reference: 'EVAL-SEED',
      });
      // the rollback is governed as any change: the proposer cannot approve it
      expect((await appRejection(approve(admin, rollback.data.ai_rollout_id))).code).toBe(
        'DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED',
      );
      await approve(approver, rollback.data.ai_rollout_id);
      expect((await app.queries.listAiRollouts()).active?.ai_rollout_id).toBe(
        rollback.data.ai_rollout_id,
      );
      // the restored row itself stays SUPERSEDED: history is never rewritten
      expect(await statusOf(firstId)).toBe('SUPERSEDED');
    });

    test('review M-1: an approver or a proposer who lost the grant is refused, and the proposal stays PROPOSED', async () => {
      const proposer = newId();
      const approver = newId();
      const set = await registerSet(proposer);
      const activeId = await seedActive(set);
      const proposed = await propose(
        proposer,
        rolloutBody({ ...set, prompt_version_id: await registerPrompt(proposer) }, activeId),
      );
      const id = proposed.data.ai_rollout_id;
      try {
        lostGrant.approvers.add(approver);
        expect((await appRejection(approve(approver, id))).code).toBe(
          'DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE',
        );
        lostGrant.approvers.delete(approver);
        lostGrant.proposers.add(proposer);
        expect((await appRejection(approve(approver, id))).code).toBe(
          'DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE',
        );
        expect(await statusOf(id)).toBe('PROPOSED');
        expect(await statusOf(activeId)).toBe('ACTIVE');
        expect(await actions(approver)).toEqual([]);
        // the proposal is left for a decline
        expect((await decline(approver, id)).data.status).toBe('DECLINED');
      } finally {
        lostGrant.approvers.clear();
        lostGrant.proposers.clear();
      }
      // the approver's grant is read before the proposer's, each with its own user
      expect(grantChecks).toContain(`decide:${approver}`);
      expect(grantChecks).toContain(`propose:${proposer}`);
    });

    test('review M-1: a composition that binds no staff-grant port cannot approve', async () => {
      const proposer = newId();
      const set = await registerSet(proposer);
      const activeId = await seedActive(set);
      const proposed = await propose(
        proposer,
        rolloutBody({ ...set, prompt_version_id: await registerPrompt(proposer) }, activeId),
      );
      const unbound = make('development', null);
      await expect(
        inTx((tx) =>
          unbound.commands.approveAiRollout(tx, {
            actor: user(newId()),
            rolloutId: proposed.data.ai_rollout_id,
            body: { expected_version: 1, reason: REASON },
          }),
        ),
      ).rejects.toThrow(TypeError);
      expect(await statusOf(proposed.data.ai_rollout_id)).toBe('PROPOSED');
    });

    test('a proposal can be declined, by the proposer too, and activates nothing', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      const activeId = await seedActive(set);
      const proposed = await propose(
        admin,
        rolloutBody({ ...set, prompt_version_id: await registerPrompt(admin) }, activeId),
      );
      const declined = await decline(admin, proposed.data.ai_rollout_id);
      expect(declined.data.status).toBe('DECLINED');
      expect(await statusOf(activeId)).toBe('ACTIVE');
      expect(await actions(admin)).toContain('ai-rollout.decline');
    });

    test('each environment has its own record: another environment is not found', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      const stagingActive = await seedActive(set, 'staging');
      const staging = make('staging');
      const next = { ...set, prompt_version_id: await registerPrompt(admin) };
      const real = await inTx((tx) =>
        staging.commands.proposeAiRollout(tx, {
          actor: user(admin),
          body: rolloutBody(next, stagingActive),
        }),
      );
      expect(real.data.environment).toBe('staging');
      expect((await app.queries.listAiRollouts()).active).toBeNull();
      expect((await appRejection(approve(newId(), real.data.ai_rollout_id))).code).toBe(
        'DIAGNOSIS_AI_ROLLOUT_NOT_FOUND',
      );
    });

    test('the history pages newest first', async () => {
      const admin = newId();
      const set = await registerSet(admin);
      const first = await seedActive(set);
      const proposed = await propose(
        admin,
        rolloutBody({ ...set, prompt_version_id: await registerPrompt(admin) }, first),
      );
      const page = await app.queries.listAiRollouts({ limit: '1' });
      expect(page.rollouts.map((r) => r.ai_rollout_id)).toEqual([proposed.data.ai_rollout_id]);
      expect(page.next_after).toBe(proposed.data.ai_rollout_id);
      const rest = await app.queries.listAiRollouts({ limit: '1', after: page.next_after ?? '' });
      expect(rest.rollouts.map((r) => r.ai_rollout_id)).toEqual([first]);
      expect((await appRejection(app.queries.listAiRollouts({ limit: '51' }))).code).toBe(
        'DIAGNOSIS_REQUEST_INVALID',
      );
    });
  });

  // ---- what the AI worker reads (plan D-17) -------------------------------------------------

  describe('the active rollout the AI worker reads', () => {
    test('is the active set with its records, or null; only the AI worker reads it', async () => {
      expect(await app.queries.getActiveAiRollout({ actor: worker })).toBeNull();
      const admin = newId();
      const set = await registerSet(admin);
      const activeId = await seedActive(set);
      const active = await app.queries.getActiveAiRollout({ actor: worker });
      expect(active).toMatchObject({
        ai_rollout_id: activeId,
        environment: 'development',
        model: { model_version_id: set.model_version_id, provider_key: 'fixture-provider' },
        prompt: { prompt_version_id: set.prompt_version_id, content_checksum: SHA },
        rule: { rule_version_id: set.rule_version_id },
      });
      await expect(app.queries.getActiveAiRollout({ actor: user(admin) })).rejects.toThrow();
    });

    test('a composition without an environment cannot read or write the record', async () => {
      const bare = make(undefined);
      await expect(bare.queries.getActiveAiRollout({ actor: worker })).rejects.toThrow(TypeError);
      await expect(bare.queries.listAiRollouts()).rejects.toThrow(TypeError);
    });
  });

  // ---- the table enforces the rules on its own (defence in depth) ---------------------------

  describe('the table guard', () => {
    const write = (sql: string, params: readonly QueryParam[]) =>
      rejection(inTx((tx) => tx.query(sql, params)));

    async function proposalRow(set: VersionSet, base: string | null, proposedBy = newId()) {
      return inTx(async (tx) => {
        const result = await tx.query<{ id: string }>(
          `INSERT INTO diagnosis.ai_rollouts
             (environment, kind, model_version_id, prompt_version_id, rule_version_id,
              base_rollout_id, evidence_reference, proposed_by)
           VALUES ('development', 'ROLLOUT', $1, $2, $3, $4, 'EVAL-1', $5) RETURNING id`,
          [set.model_version_id, set.prompt_version_id, set.rule_version_id, base, proposedBy],
        );
        return result.rows[0]?.id ?? '';
      });
    }
    const activate = (id: string, decidedBy: string) =>
      write(
        `UPDATE diagnosis.ai_rollouts SET status = 'ACTIVE', decided_by = $2, decided_at = now(),
           version = version + 1 WHERE id = $1`,
        [id, decidedBy],
      );

    test('a row is born a proposal, and is never deleted', async () => {
      const set = await registerSet(newId());
      const born = await write(
        `INSERT INTO diagnosis.ai_rollouts
           (environment, kind, model_version_id, prompt_version_id, rule_version_id,
            evidence_reference, status, proposed_by, decided_by, decided_at)
         VALUES ('development', 'ROLLOUT', $1, $2, $3, 'EVAL-1', 'ACTIVE', $4, $5, now())`,
        [set.model_version_id, set.prompt_version_id, set.rule_version_id, newId(), newId()],
      );
      expect(constraintOf(born)).toBe('ai_rollouts_born_proposed');
      const id = await proposalRow(set, null);
      expect(
        constraintOf(await write('DELETE FROM diagnosis.ai_rollouts WHERE id = $1', [id])),
      ).toBe('ai_rollouts_no_delete');
    });

    test('the proposer cannot activate their own row', async () => {
      const set = await registerSet(newId());
      const activeId = await seedActive(set);
      const proposer = newId();
      const id = await proposalRow(
        { ...set, prompt_version_id: await registerPrompt(proposer) },
        activeId,
        proposer,
      );
      await inTx((tx) =>
        tx.query(
          `UPDATE diagnosis.ai_rollouts SET status = 'SUPERSEDED', superseded_at = now(),
             version = version + 1 WHERE id = $1`,
          [activeId],
        ),
      );
      expect(constraintOf(await activate(id, proposer))).toBe('ai_rollouts_second_person_check');
    });

    test('a model switch and a stale base are refused at activation', async () => {
      const set = await registerSet(newId());
      // no active row and no base: the first rollout sets a model
      const first = await proposalRow(set, null);
      expect(constraintOf(await activate(first, newId()))).toBe(
        'ai_rollouts_model_switch_owner_approval',
      );
      await inTx(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query('DELETE FROM diagnosis.ai_rollouts');
      });
      // a base that is still active (not superseded first) is stale
      const activeId = await seedActive(set);
      const next = await proposalRow(
        { ...set, prompt_version_id: await registerPrompt(newId()) },
        activeId,
      );
      expect(constraintOf(await activate(next, newId()))).toBe('ai_rollouts_stale_base');
    });

    test('only the governed moves are allowed', async () => {
      const set = await registerSet(newId());
      const id = await proposalRow(set, null);
      const moved = await write(
        `UPDATE diagnosis.ai_rollouts SET status = 'SUPERSEDED', superseded_at = now(),
           decided_by = $2, decided_at = now(), version = version + 1 WHERE id = $1`,
        [id, newId()],
      );
      expect(constraintOf(moved)).toBe('ai_rollouts_transition');
      const fixed = await write(
        `UPDATE diagnosis.ai_rollouts SET evidence_reference = 'EVAL-2' WHERE id = $1`,
        [id],
      );
      expect(constraintOf(fixed)).toBe('ai_rollouts_identity_fixed');
    });
  });
});
