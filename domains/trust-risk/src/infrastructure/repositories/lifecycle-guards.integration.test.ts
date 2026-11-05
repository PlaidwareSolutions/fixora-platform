import type { Database, QueryParam, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type PolicyVersionAggregate,
  type PolicyVersionState,
  POLICY_VERSION_STATES,
} from '../../domain/aggregates/policy-version.js';
import type { PolicyVersionChanges } from '../../domain/aggregates/policy-version-repository.js';
import {
  type RetentionHoldAggregate,
  newRetentionHold,
  retentionHoldRelease,
} from '../../domain/aggregates/retention-hold.js';
import {
  TEST_REGISTRY,
  activation,
  approve,
  changesOf,
  createDraft,
  daysFromNow,
  newUser,
  policyVersionRepository,
  registerPolicy,
  retentionHoldRepository,
  save,
} from './policy-fixtures.test-support.js';
import { SERIALISE_LIFECYCLE_SQL } from './policy-version-repository.js';
import {
  REPEATABLE_READ_SQL,
  appRejection,
  connectTestDatabase,
  constraintOf,
  contend,
  newId,
  recordingTransaction,
  rejection,
  sqlstateOf,
} from './risk.test-support.js';
import { write } from './sql.js';

/**
 * The database side of FIX-RISK-003 against a real PostgreSQL (decisions D9 and D13; AC-01 and
 * AC-08, database half): migration `0013` refuses every policy version state change outside the
 * ADR-0010 PE-12 pairs (`policy_versions_transition_check`), an `APPROVED` or `ACTIVE` version
 * without an approval (`policy_versions_approval_present_check`) and any state change of a
 * `RELEASED` hold (`retention_holds_released_terminal`), leaving the row and the release record as
 * they were; its triggers sort where D13 places them; and `serialiseLifecycle` sends exactly the
 * activation-guard bump and serialises two lifecycle changes of one policy. Writes go through the
 * repositories (built with `TEST_REGISTRY`) or the repositories' `write`, so a refusal surfaces as
 * `RISK_WRITE_REJECTED` with the PostgreSQL error on `cause`. Every test creates its own policies
 * and holds. Trigger names are read with `ORDER BY ... COLLATE "C"`, the byte order PostgreSQL
 * fires them in, so the comparison does not depend on the server's collation.
 */

/** ADR-0010 PE-12 (FIX-RISK-003 D2): the state pairs `0013` admits. */
const LEGAL_PAIRS: ReadonlySet<string> = new Set([
  'DRAFT>VALIDATED',
  'VALIDATED>APPROVED',
  'APPROVED>ACTIVE',
  'ACTIVE>RETIRED',
  'DRAFT>RETIRED',
  'VALIDATED>RETIRED',
  'APPROVED>RETIRED',
]);

const PAIRS: readonly (readonly [PolicyVersionState, PolicyVersionState])[] =
  POLICY_VERSION_STATES.flatMap((from) =>
    POLICY_VERSION_STATES.filter((to) => to !== from).map((to) => [from, to] as const),
  );

describe('FIX-RISK-003 D13 and D9: the risk lifecycle guards against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const raw = (sql: string, params: readonly QueryParam[]) => inTx((tx) => write(tx, sql, params));
  const loadVersion = (id: string) => inTx((tx) => policyVersionRepository.load(tx, id));
  const loadHold = (id: string) => inTx((tx) => retentionHoldRepository.load(tx, id));
  const activationGuard = async (policyDefinitionId: string): Promise<number> =>
    Number(
      (
        await adm().rows<{ activation_guard: string }>(
          'SELECT activation_guard::text AS activation_guard FROM risk.policy_definitions WHERE id = $1',
          [policyDefinitionId],
        )
      )[0]?.activation_guard ?? -1,
    );
  const beforeUpdateTriggers = async (table: string): Promise<string[]> =>
    (
      await adm().rows<{ name: string }>(
        `SELECT t.tgname AS name FROM pg_trigger AS t
         JOIN pg_class AS c ON c.oid = t.tgrelid JOIN pg_namespace AS n ON n.oid = c.relnamespace
         WHERE n.nspname = 'risk' AND c.relname = $1 AND NOT t.tgisinternal
           AND (t.tgtype & 2) <> 0 AND (t.tgtype & 16) <> 0
         ORDER BY t.tgname COLLATE "C"`,
        [table],
      )
    ).map((row) => row.name);

  /** A version of its own policy in `state`, reached along the legal PE-12 path (`RETIRED` after `ACTIVE`). */
  const versionIn = async (state: PolicyVersionState): Promise<PolicyVersionAggregate> => {
    const definition = await registerPolicy(db());
    const draft = await createDraft(db(), definition.id);
    if (state === 'DRAFT') return draft;
    if (state === 'VALIDATED') return save(db(), draft, { state: 'VALIDATED' });
    const approved = await approve(db(), draft);
    if (state === 'APPROVED') return approved;
    const active = await inTx((tx) =>
      policyVersionRepository.save(tx, activation(approved, daysFromNow(-1))),
    );
    if (state === 'ACTIVE') return active;
    return save(db(), active, { state: 'RETIRED', retiredAt: new Date() });
  };

  /**
   * The changes that move `version` to `to` with every other field valid for `to`: an approval for
   * `APPROVED` and `ACTIVE` (the recorded one kept), a start and an activation time for `ACTIVE`
   * (the recorded ones kept), a retirement time for `RETIRED`. Only the state pair can then be
   * refused.
   */
  const moveTo = (
    version: PolicyVersionAggregate,
    to: PolicyVersionState,
  ): PolicyVersionChanges => {
    const now = new Date();
    const needsApproval = to === 'APPROVED' || to === 'ACTIVE';
    return changesOf(version, {
      state: to,
      ...(needsApproval && version.approvedAt === null
        ? { approval: { approvedBy: newUser(), approvedAt: now } }
        : {}),
      ...(to === 'ACTIVE'
        ? {
            effectiveFrom: version.effectiveFrom ?? daysFromNow(-1),
            activatedAt: version.activatedAt ?? now,
          }
        : {}),
      ...(to === 'RETIRED' ? { retiredAt: version.retiredAt ?? now } : {}),
      stateChangedAt: now,
    });
  };

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  describe('trigger order (D13)', () => {
    test('policy_versions: the content guard, then the edge guard, then the exclusive-activation guard', async () => {
      expect(await beforeUpdateTriggers('policy_versions')).toEqual([
        'policy_versions_guard_content',
        'policy_versions_guard_edge',
        'policy_versions_guard_exclusive_active',
      ]);
    });

    test('retention_holds: the update guard, then the released-terminal guard', async () => {
      expect(await beforeUpdateTriggers('retention_holds')).toEqual([
        'retention_holds_guard_update',
        'retention_holds_released_terminal',
      ]);
    });
  });

  describe('policy version transitions (D2, policy_versions_transition_check)', () => {
    test('the pairs enumerated here are the 20 changes of state, 7 of them legal', () => {
      expect(PAIRS).toHaveLength(20);
      expect(PAIRS.filter(([from, to]) => LEGAL_PAIRS.has(`${from}>${to}`))).toHaveLength(7);
    });

    test.each(PAIRS)('%s -> %s through save', async (from, to) => {
      const version = await versionIn(from);
      expect(version.state).toBe(from);
      const move = (tx: Transaction) => policyVersionRepository.save(tx, moveTo(version, to));
      if (LEGAL_PAIRS.has(`${from}>${to}`)) {
        expect((await inTx(move)).state).toBe(to);
        return;
      }
      const error = await appRejection(inTx(move));
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(sqlstateOf(error)).toBe('23514');
      // the 0010 content guard fires first, so a return to DRAFT keeps its own refusal
      expect(constraintOf(error)).toBe(
        to === 'DRAFT' ? 'policy_versions_draft_not_reopened' : 'policy_versions_transition_check',
      );
      expect(await loadVersion(version.id)).toEqual(version);
    });

    test('a raw UPDATE cannot reactivate a RETIRED version or jump a DRAFT to ACTIVE', async () => {
      const retired = await versionIn('RETIRED');
      const reactivated = await appRejection(
        raw("UPDATE risk.policy_versions SET state = 'ACTIVE' WHERE id = $1", [retired.id]),
      );
      expect(constraintOf(reactivated)).toBe('policy_versions_transition_check');
      expect(await loadVersion(retired.id)).toEqual(retired);

      const draft = await versionIn('DRAFT');
      const jumped = await appRejection(
        raw(
          "UPDATE risk.policy_versions SET state = 'ACTIVE', effective_from = now(), activated_at = now(), approved_by_actor_type = 'user', approved_by_actor_id = $2, approved_at = now() WHERE id = $1",
          [draft.id, newId()],
        ),
      );
      expect(constraintOf(jumped)).toBe('policy_versions_transition_check');
      expect(await loadVersion(draft.id)).toEqual(draft);
    });

    test('an illegal pair is refused before the exclusive-activation guard runs', async () => {
      // a RETIRED version whose window overlaps an ACTIVE successor at the same exact scope: a
      // reactivation would break both guards, and the edge guard, which sorts first, reports it
      const definition = await registerPolicy(db());
      const first = await approve(db(), await createDraft(db(), definition.id));
      const active = await inTx((tx) =>
        policyVersionRepository.save(tx, activation(first, daysFromNow(-10), daysFromNow(10))),
      );
      const retired = await save(db(), active, { state: 'RETIRED', retiredAt: new Date() });
      const second = await approve(db(), await createDraft(db(), definition.id));
      await inTx((tx) => policyVersionRepository.save(tx, activation(second, daysFromNow(-1))));
      const guardBefore = await activationGuard(definition.id);
      const error = await appRejection(
        inTx((tx) => policyVersionRepository.save(tx, moveTo(retired, 'ACTIVE'))),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(error)).toBe('policy_versions_transition_check');
      expect(await activationGuard(definition.id)).toBe(guardBefore);
      expect(await loadVersion(retired.id)).toEqual(retired);
    });

    test('a save that keeps the state is not a transition: a DRAFT window and an ACTIVE end still change', async () => {
      const draft = await versionIn('DRAFT');
      const scheduled = await save(db(), draft, {
        effectiveFrom: daysFromNow(2),
        effectiveTo: daysFromNow(9),
      });
      expect(scheduled).toMatchObject({ state: 'DRAFT', version: draft.version + 1 });
      const active = await versionIn('ACTIVE');
      const end = daysFromNow(3);
      const shortened = await save(db(), active, { effectiveTo: end });
      expect(shortened).toMatchObject({ state: 'ACTIVE', effectiveTo: end });
    });
  });

  describe('an APPROVED or ACTIVE version carries its approval (policy_versions_approval_present_check)', () => {
    test('VALIDATED -> APPROVED without an approval is refused through save and raw SQL', async () => {
      const validated = await versionIn('VALIDATED');
      const viaSave = await appRejection(
        inTx((tx) => policyVersionRepository.save(tx, changesOf(validated, { state: 'APPROVED' }))),
      );
      expect(viaSave.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(viaSave)).toBe('policy_versions_approval_present_check');
      expect(sqlstateOf(viaSave)).toBe('23514');
      const viaRaw = await appRejection(
        raw("UPDATE risk.policy_versions SET state = 'APPROVED' WHERE id = $1", [validated.id]),
      );
      expect(constraintOf(viaRaw)).toBe('policy_versions_approval_present_check');
      expect(await loadVersion(validated.id)).toEqual(validated);
    });

    test('the same move with an approval is stored', async () => {
      const validated = await versionIn('VALIDATED');
      const approvedBy = newUser();
      const approved = await save(db(), validated, {
        state: 'APPROVED',
        approval: { approvedBy, approvedAt: new Date() },
      });
      expect(approved).toMatchObject({ state: 'APPROVED', approvedBy });
    });
  });

  describe('a RELEASED hold stays RELEASED (retention_holds_released_terminal)', () => {
    const placeAndRelease = async (): Promise<RetentionHoldAggregate> => {
      const placed = await inTx((tx) =>
        retentionHoldRepository.place(
          tx,
          newRetentionHold(
            {
              subject: { type: 'job', id: newId() },
              kind: 'legal',
              reason: 'claim reference',
              placedBy: newUser(),
            },
            TEST_REGISTRY,
          ),
        ),
      );
      return inTx((tx) =>
        retentionHoldRepository.save(tx, {
          id: placed.id,
          version: placed.version,
          state: 'RELEASED',
          release: retentionHoldRelease({
            releasedBy: newUser(),
            releasedAt: new Date(Date.now() + 1000),
            reason: 'claim closed',
          }),
        }),
      );
    };

    test('ACTIVE -> RELEASED is stored with its release record', async () => {
      const released = await placeAndRelease();
      expect(released).toMatchObject({ state: 'RELEASED', release: { reason: 'claim closed' } });
    });

    test('a reopen through save is refused and the release record stays intact', async () => {
      const released = await placeAndRelease();
      const error = await appRejection(
        inTx((tx) =>
          retentionHoldRepository.save(tx, {
            id: released.id,
            version: released.version,
            state: 'ACTIVE',
            release: null,
          }),
        ),
      );
      expect(error.code).toBe('RISK_WRITE_REJECTED');
      expect(constraintOf(error)).toBe('retention_holds_released_terminal');
      expect(sqlstateOf(error)).toBe('23514');
      expect(await loadHold(released.id)).toEqual(released);
    });

    test.each([
      ['the state alone', "state = 'ACTIVE'"],
      [
        'the state and the release record cleared',
        "state = 'ACTIVE', released_at = NULL, released_by_actor_type = NULL, released_by_actor_id = NULL, release_reason = NULL",
      ],
    ])('a raw reopen changing %s is refused', async (_case, assignment) => {
      const released = await placeAndRelease();
      const error = await appRejection(
        raw(`UPDATE risk.retention_holds SET ${assignment} WHERE id = $1`, [released.id]),
      );
      expect(constraintOf(error)).toBe('retention_holds_released_terminal');
      expect(await loadHold(released.id)).toEqual(released);
    });

    test('a save that keeps RELEASED and its record is not a transition', async () => {
      const released = await placeAndRelease();
      const saved = await inTx((tx) =>
        retentionHoldRepository.save(tx, {
          id: released.id,
          version: released.version,
          state: 'RELEASED',
          release: released.release,
        }),
      );
      expect(saved).toMatchObject({
        state: 'RELEASED',
        release: released.release,
        version: released.version + 1,
      });
    });
  });

  describe('serialiseLifecycle (D9)', () => {
    test('sends exactly the activation-guard bump and increments it by one', async () => {
      expect(SERIALISE_LIFECYCLE_SQL).toBe(
        'UPDATE risk.policy_definitions SET activation_guard = activation_guard + 1 WHERE id = $1',
      );
      const definition = await registerPolicy(db());
      const before = await activationGuard(definition.id);
      const statements: string[] = [];
      await inTx((tx) =>
        policyVersionRepository.serialiseLifecycle(
          recordingTransaction(tx, statements),
          definition.id,
        ),
      );
      expect(statements).toEqual([SERIALISE_LIFECYCLE_SQL]);
      expect(await activationGuard(definition.id)).toBe(before + 1);
    });

    test('an unknown definition is RISK_WRITE_REJECTED; a malformed id a TypeError', async () => {
      const unknown = await appRejection(
        inTx((tx) => policyVersionRepository.serialiseLifecycle(tx, newId())),
      );
      expect(unknown.code).toBe('RISK_WRITE_REJECTED');
      const malformed = await rejection(
        inTx((tx) => policyVersionRepository.serialiseLifecycle(tx, 'not-a-uuid')),
      );
      expect(malformed).toBeInstanceOf(TypeError);
    });

    test('READ COMMITTED: a second lifecycle change of the policy waits, then both commit', async () => {
      const definition = await registerPolicy(db());
      const before = await activationGuard(definition.id);
      const [a, b] = await contend(
        db(),
        (tx) => policyVersionRepository.serialiseLifecycle(tx, definition.id),
        (tx) => policyVersionRepository.serialiseLifecycle(tx, definition.id),
        (sql) => sql === SERIALISE_LIFECYCLE_SQL,
      );
      expect(a.ok).toBe(true);
      expect(b.ok).toBe(true);
      expect(await activationGuard(definition.id)).toBe(before + 2);
    });

    test('REPEATABLE READ: the second is the retryable serialization failure', async () => {
      const definition = await registerPolicy(db());
      const before = await activationGuard(definition.id);
      const [a, b] = await contend(
        db(),
        async (tx) => {
          await tx.query(REPEATABLE_READ_SQL);
          await policyVersionRepository.serialiseLifecycle(tx, definition.id);
        },
        async (tx) => {
          await tx.query(REPEATABLE_READ_SQL);
          // the snapshot is taken before the first transaction commits
          await tx.query('SELECT 1 AS snapshot');
          await policyVersionRepository.serialiseLifecycle(tx, definition.id);
        },
        (sql) => sql === SERIALISE_LIFECYCLE_SQL,
      );
      expect(a.ok).toBe(true);
      if (b.ok) throw new Error('the second transaction should have failed');
      if (!isAppError(b.error)) throw new Error('expected an AppError', { cause: b.error });
      expect(b.error.code).toBe('DATABASE_SERIALIZATION_FAILURE');
      expect(b.error.retryable).toBe(true);
      expect(await activationGuard(definition.id)).toBe(before + 1);
    });
  });
});
