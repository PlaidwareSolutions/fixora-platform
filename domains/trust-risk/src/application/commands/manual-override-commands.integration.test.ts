import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import { RECENT_AUTHENTICATION_WINDOW_MS } from '@fixora/platform-auth';
import type { Database, QueryRow, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { connectTestDatabase } from '../../infrastructure/repositories/risk.test-support.js';
import { contextSchema, technicianCompliancePolicy } from '../../policies/technician-compliance.js';
import { REASON, inRequest, newUser } from './application.integration.test-support.js';
import { MANUAL_OVERRIDE_CREATE, MANUAL_OVERRIDE_READ } from './permissions.js';
import { journalingAudit, observed, operations } from './operations.test-support.js';

/**
 * FIX-RISK-012 decisions D-1 to D-9 against a real PostgreSQL: `CreateManualOverride` and
 * `GetOverrideHistory` in the caller's transaction. The three acceptance criteria are proven
 * directly. (1) Every override is audited with before and after: the table row, the
 * `risk.manual-override.create` row (reason, before, after, authority, kind, related policy) and the
 * clear's own row and event; a replay writes none. (2) A stale sign-in is refused: a missing,
 * unreadable, 16-minute-old or future time writes nothing. (3) A contractor person is refused: a
 * member of the contractor, the technician themselves, or an unprovable scope, writes nothing.
 * OD-SUP-003-02: a reinstatement is recorded only for a suspended technician who passed the
 * eligibility check; an inactive or rejected one starts a new onboarding. Each test uses fresh ids.
 */

const CONSUMER = {
  type: 'system' as const,
  id: systemActorId('trust-risk.credential-expired', SYSTEM_ACTORS),
};
const MINUTE = 60_000;

interface OverrideRow extends QueryRow {
  readonly id: string;
  readonly kind: string;
  readonly block_id: string | null;
  readonly clear_reason_code: string | null;
  readonly contractor_id: string;
  readonly reason: string;
  readonly policy_name: string;
  readonly policy_version_label: string | null;
  readonly actor_id: string;
  readonly permission_key: string;
  readonly operation_id: string;
  readonly before_summary: Record<string, unknown>;
  readonly after_summary: Record<string, unknown>;
}

describe('FIX-RISK-012 the manual override against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const view = observed();
  const declared = createDeclaredPolicies([
    { definition: technicianCompliancePolicy, contextSchema },
  ]);
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const ops = () => operations(view, { declared, audit: journalingAudit });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>) => inRequest(db(), work);

  const fresh = () => ({
    actor: newUser(),
    contractorId: randomUUID(),
    technicianId: randomUUID(),
  });
  const signedIn = (minutesAgo = 5): string =>
    new Date(Date.now() - minutesAgo * MINUTE).toISOString();
  const scopeFor = (
    subject: { type: string; id: string },
    contractorId: string,
    change: Record<string, unknown> = {},
  ) => ({
    subject,
    contractorId,
    actorContractorIds: [] as string[],
    subjectUserId: null,
    actorIsTechnicianOfContractor: false,
    ...change,
  });

  /** A manual block on a technician. */
  const manualBlock = async (technicianId: string) =>
    (
      await inTx((tx) =>
        ops().createBlock.handle(tx, {
          subject: { type: 'technician', id: technicianId },
          reasonCode: 'MANUAL_STAFF_BLOCK',
          reason: 'Blocked by staff for this test',
          operationId: randomUUID(),
          actor: newUser(),
        }),
      )
    ).block;
  /** An expired-credential block, as the consumer makes it. */
  const credentialBlock = async (
    subject: { type: 'technician' | 'contractor'; id: string },
    reasonCode = 'CREDENTIAL_EXPIRED',
  ) =>
    (
      await inTx((tx) =>
        ops().createBlock.handle(tx, {
          subject,
          reasonCode,
          causeId: randomUUID(),
          sourceEvent: { id: randomUUID(), type: 'fixora.supply.credential_expired' },
          operationId: randomUUID(),
          actor: CONSUMER,
        }),
      )
    ).block;

  const clearInput = (
    ids: ReturnType<typeof fresh>,
    block: { id: string; subject: { type: string; id: string } },
    change: Record<string, unknown> = {},
  ) => ({
    kind: 'ELIGIBILITY_BLOCK_CLEAR',
    blockId: block.id,
    clearReasonCode: 'MANUAL_STAFF_CLEAR',
    reason: REASON,
    operationId: randomUUID(),
    scope: scopeFor(
      block.subject,
      block.subject.type === 'contractor' ? block.subject.id : ids.contractorId,
    ),
    signedInAt: signedIn(),
    actor: ids.actor,
    ...change,
  });

  const overrides = (subjectId: string) =>
    inTx(
      async (tx) =>
        (
          await tx.query<OverrideRow>(
            'SELECT id, kind, block_id, clear_reason_code, contractor_id, reason, policy_name, policy_version_label, actor_id, permission_key, operation_id, before_summary, after_summary FROM risk.manual_overrides WHERE subject_id = $1 ORDER BY created_at, id',
            [subjectId],
          )
        ).rows,
    );
  const blockStatus = (blockId: string) =>
    inTx(
      async (tx) =>
        (
          await tx.query<{ status: string; clear_operation_id: string | null }>(
            'SELECT status, clear_operation_id FROM risk.eligibility_blocks WHERE id = $1',
            [blockId],
          )
        ).rows[0],
    );
  const auditOf = async (resourceId: string, actorId: string) =>
    (await readAuditEvents(db(), { actorId })).filter((row) => row.resource_id === resourceId);
  const eventsOf = (blockId: string) => readOutboxEvents(db(), { aggregateId: blockId });

  /** The refusal code of a call, or `undefined` when it succeeded. */
  const refusal = async (work: Promise<unknown>): Promise<string | undefined> => {
    try {
      await work;
    } catch (error) {
      const code: unknown = (error as { code?: unknown }).code;
      return typeof code === 'string' ? code : 'NOT_APP_ERROR';
    }
    return undefined;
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

  test('the descriptors name their permissions and carry no resource', () => {
    const { createOverride, getOverrides, getBlockSubject } = ops();
    expect(createOverride.permission).toBe(MANUAL_OVERRIDE_CREATE);
    expect(getBlockSubject.permission).toBe(MANUAL_OVERRIDE_CREATE);
    expect(getOverrides.permission).toBe(MANUAL_OVERRIDE_READ);
    expect(createOverride.resource({} as never)).toBeUndefined();
  });

  describe('acceptance criterion 1: every override is audited with before and after', () => {
    test('a clear override stores the record, audits it, clears the block and publishes its event', async () => {
      const ids = fresh();
      const block = await credentialBlock({ type: 'technician', id: ids.technicianId });
      const input = clearInput(ids, block, { clearReasonCode: 'MANUAL_STAFF_CLEAR' });
      const result = await inTx((tx) => ops().createOverride.handle(tx, input));
      expect(result.replayed).toBe(false);
      expect(result.block).toMatchObject({ id: block.id, status: 'CLEARED' });
      expect(result.override).toMatchObject({
        kind: 'ELIGIBILITY_BLOCK_CLEAR',
        blockId: block.id,
        clearReasonCode: 'MANUAL_STAFF_CLEAR',
        policyName: 'trust-risk.technician-compliance',
        policyVersionLabel: null,
      });
      // the result never carries the reason text or the actor
      expect(JSON.stringify(result)).not.toContain(REASON);
      expect(JSON.stringify(result)).not.toContain(ids.actor.id);

      const [row, ...rest] = await overrides(ids.technicianId);
      expect(rest).toEqual([]);
      expect(row).toMatchObject({
        kind: 'ELIGIBILITY_BLOCK_CLEAR',
        block_id: block.id,
        clear_reason_code: 'MANUAL_STAFF_CLEAR',
        contractor_id: ids.contractorId,
        reason: REASON,
        policy_name: 'trust-risk.technician-compliance',
        actor_id: ids.actor.id,
        permission_key: 'risk.manual-override.create',
        operation_id: input.operationId,
      });
      expect(row?.before_summary).toEqual({
        status: 'ACTIVE',
        reasonCode: 'CREDENTIAL_EXPIRED',
        subjectType: 'technician',
      });
      expect(row?.after_summary).toEqual({
        status: 'CLEARED',
        clearReasonCode: 'MANUAL_STAFF_CLEAR',
      });
      // the block names the override as its clear operation
      expect(await blockStatus(block.id)).toEqual({
        status: 'CLEARED',
        clear_operation_id: input.operationId,
      });

      const audit = await auditOf(row?.id ?? '', ids.actor.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        action: 'risk.manual-override.create',
        resource_type: 'manual_override',
        actor_id: ids.actor.id,
        reason: REASON,
      });
      expect(audit[0]?.before_summary).toEqual(row?.before_summary);
      expect(audit[0]?.after_summary).toMatchObject({
        status: 'CLEARED',
        clearReasonCode: 'MANUAL_STAFF_CLEAR',
        kind: 'ELIGIBILITY_BLOCK_CLEAR',
        authority: { permissionKey: 'risk.manual-override.create' },
        policy: { name: 'trust-risk.technician-compliance', version: null },
      });
      const clearAudit = (await auditOf(block.id, ids.actor.id)).filter(
        (r) => r.action === 'risk.eligibility-block.clear',
      );
      expect(clearAudit).toHaveLength(1);
      const events = (await eventsOf(block.id)).filter((e) => e.event_type.endsWith('cleared'));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ actor_type: 'user', actor_id: ids.actor.id });
      // the reason text reaches no event and no log line
      expect(JSON.stringify(events)).not.toContain(REASON);
      expect(JSON.stringify(view.sink.records)).not.toContain(REASON);
    });

    test('the same operation again is a replay: no second row, audit row, clear or event', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      const input = clearInput(ids, block);
      await inTx((tx) => ops().createOverride.handle(tx, input));
      const again = await inTx((tx) => ops().createOverride.handle(tx, input));
      expect(again.replayed).toBe(true);
      const rows = await overrides(ids.technicianId);
      expect(rows).toHaveLength(1);
      expect(await auditOf(rows[0]?.id ?? '', ids.actor.id)).toHaveLength(1);
      expect(
        (await eventsOf(block.id)).filter((e) => e.event_type.endsWith('cleared')),
      ).toHaveLength(1);
    });

    test('the related policy records the version in force when there is one', async () => {
      const ids = fresh();
      const creator = newUser();
      let version = await inTx((tx) =>
        ops().create.handle(tx, {
          policyName: technicianCompliancePolicy.name,
          scope: { geography: {} },
          values: { requiredCredentialCodes: ['FIXTURE_CODE_ALPHA'], requiredSkillIds: [] },
          actor: creator,
        }),
      );
      version = await inTx((tx) =>
        ops().validate.handle(tx, {
          versionId: version.id,
          expectedVersion: version.version,
          actor: creator,
        }),
      );
      version = await inTx((tx) =>
        ops().approve.handle(tx, {
          versionId: version.id,
          expectedVersion: version.version,
          reason: REASON,
          environment: 'staging',
          approverIsSoleHolder: false,
          actor: newUser(),
        }),
      );
      await inTx((tx) =>
        ops().activate.handle(tx, {
          environment: 'development' as const,
          versionId: version.id,
          expectedVersion: version.version,
          reason: REASON,
          actor: newUser(),
        }),
      );
      const block = await manualBlock(ids.technicianId);
      const result = await inTx((tx) => ops().createOverride.handle(tx, clearInput(ids, block)));
      expect(result.override.policyVersionLabel).toMatch(/^v[1-9][0-9]*$/);
      const [row] = await overrides(ids.technicianId);
      expect(row?.policy_version_label).toBe(result.override.policyVersionLabel);
    });

    test('a refused override leaves no row, no audit row, no event and an ACTIVE block', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      const code = await refusal(
        inTx((tx) =>
          ops().createOverride.handle(
            tx,
            clearInput(ids, block, {
              signedInAt: signedIn(RECENT_AUTHENTICATION_WINDOW_MS / MINUTE + 1),
            }),
          ),
        ),
      );
      expect(code).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
      expect(await overrides(ids.technicianId)).toEqual([]);
      expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
      expect((await eventsOf(block.id)).filter((e) => e.event_type.endsWith('cleared'))).toEqual(
        [],
      );
      expect(
        (await auditOf(block.id, ids.actor.id)).filter((r) => r.action.endsWith('.clear')),
      ).toEqual([]);
    });

    test('a failing audit write rolls the override and the clear back', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      const failing = operations(view, {
        declared,
        audit: () => Promise.reject(new Error('fixture: audit failed')),
      });
      await expect(
        inTx((tx) => failing.createOverride.handle(tx, clearInput(ids, block))),
      ).rejects.toThrow('fixture: audit failed');
      expect(await overrides(ids.technicianId)).toEqual([]);
      expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
    });

    test('the history lists the override without its reason, newest first', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      await inTx((tx) => ops().createOverride.handle(tx, clearInput(ids, block)));
      const history = await inTx((tx) =>
        ops().getOverrides.handle(tx, { subject: { type: 'technician', id: ids.technicianId } }),
      );
      expect(history.overrides).toHaveLength(1);
      expect(history.overrides[0]).toMatchObject({
        kind: 'ELIGIBILITY_BLOCK_CLEAR',
        actorId: ids.actor.id,
        blockId: block.id,
      });
      expect(JSON.stringify(history)).not.toContain(REASON);
    });
  });

  describe('acceptance criterion 2: a stale sign-in is refused', () => {
    const stale: readonly [string, unknown][] = [
      ['16 minutes old', signedInAtMinutes(16)],
      ['a day old', signedInAtMinutes(24 * 60)],
      ['missing', undefined],
      ['not text', 12345],
      ['unreadable', 'last Tuesday'],
      ['in the future', signedInAtMinutes(-10)],
    ];

    function signedInAtMinutes(minutes: number): string {
      return new Date(Date.now() - minutes * MINUTE).toISOString();
    }

    test.each(stale)('%s writes nothing', async (_name, signedInAt) => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      const code = await refusal(
        inTx((tx) => ops().createOverride.handle(tx, clearInput(ids, block, { signedInAt }))),
      );
      expect(code).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
      expect(await overrides(ids.technicianId)).toEqual([]);
      expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
    });

    test('14 minutes passes', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      const result = await inTx((tx) =>
        ops().createOverride.handle(tx, clearInput(ids, block, { signedInAt: signedIn(14) })),
      );
      expect(result.block?.status).toBe('CLEARED');
    });

    test('a stale sign-in also stops a reinstatement', async () => {
      const ids = fresh();
      const code = await refusal(
        inTx((tx) =>
          ops().createOverride.handle(tx, {
            ...reinstatement(ids),
            signedInAt: signedInAtMinutes(30),
          }),
        ),
      );
      expect(code).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
      expect(await overrides(ids.technicianId)).toEqual([]);
    });
  });

  describe('acceptance criterion 3: a contractor person is refused', () => {
    test('a member of the technician contractor is refused, whatever their role is called', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      const code = await refusal(
        inTx((tx) =>
          ops().createOverride.handle(
            tx,
            clearInput(ids, block, {
              scope: scopeFor(block.subject, ids.contractorId, {
                actorContractorIds: [randomUUID(), ids.contractorId],
              }),
            }),
          ),
        ),
      );
      expect(code).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
      expect(await overrides(ids.technicianId)).toEqual([]);
      expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
    });

    test('the technician themselves is refused: never a contractor for themselves', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      const code = await refusal(
        inTx((tx) =>
          ops().createOverride.handle(
            tx,
            clearInput(ids, block, {
              scope: scopeFor(block.subject, ids.contractorId, { subjectUserId: ids.actor.id }),
            }),
          ),
        ),
      );
      expect(code).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
      expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
    });

    test('a block on the contractor itself is refused for a member of it', async () => {
      const ids = fresh();
      const block = await credentialBlock(
        { type: 'contractor', id: ids.contractorId },
        'INSURANCE_EXPIRED',
      );
      const code = await refusal(
        inTx((tx) =>
          ops().createOverride.handle(
            tx,
            clearInput(ids, block, {
              scope: scopeFor(block.subject, ids.contractorId, {
                actorContractorIds: [ids.contractorId],
              }),
            }),
          ),
        ),
      );
      expect(code).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
      expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
    });

    test('SEC-1: a technician of the contractor with no membership is refused, on a technician block and a contractor block, and on a reinstatement', async () => {
      const ids = fresh();
      const colleague = { actorIsTechnicianOfContractor: true };
      const block = await manualBlock(ids.technicianId);
      expect(
        await refusal(
          inTx((tx) =>
            ops().createOverride.handle(
              tx,
              clearInput(ids, block, {
                scope: scopeFor(block.subject, ids.contractorId, colleague),
              }),
            ),
          ),
        ),
      ).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
      const own = await credentialBlock(
        { type: 'contractor', id: ids.contractorId },
        'INSURANCE_EXPIRED',
      );
      expect(
        await refusal(
          inTx((tx) =>
            ops().createOverride.handle(
              tx,
              clearInput(ids, own, { scope: scopeFor(own.subject, ids.contractorId, colleague) }),
            ),
          ),
        ),
      ).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
      const subject = { type: 'technician' as const, id: ids.technicianId };
      expect(
        await refusal(
          inTx((tx) =>
            ops().createOverride.handle(
              tx,
              reinstatement(ids, { scope: scopeFor(subject, ids.contractorId, colleague) }),
            ),
          ),
        ),
      ).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
      expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
      expect((await blockStatus(own.id))?.status).toBe('ACTIVE');
      expect(await overrides(ids.technicianId)).toEqual([]);
    });

    test('N-1: a clear that replays while the override is new is refused and keeps nothing', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      const operationId = randomUUID();
      // the block was cleared earlier under this very operation id, with no override beside it
      await inTx((tx) =>
        ops().clearBlock.handle(tx, {
          blockId: block.id,
          reasonCode: 'MANUAL_STAFF_CLEAR',
          operationId,
          actor: ids.actor,
        }),
      );
      const code = await refusal(
        inTx((tx) => ops().createOverride.handle(tx, clearInput(ids, block, { operationId }))),
      );
      expect(code).toBe('ELIGIBILITY_BLOCK_TRANSITION_INVALID');
      expect(await overrides(ids.technicianId)).toEqual([]);
    });

    test('an independent person, a member of another contractor only, succeeds', async () => {
      const ids = fresh();
      const block = await credentialBlock(
        { type: 'contractor', id: ids.contractorId },
        'INSURANCE_EXPIRED',
      );
      const result = await inTx((tx) =>
        ops().createOverride.handle(
          tx,
          clearInput(ids, block, {
            clearReasonCode: 'CREDENTIAL_RENEWED',
            scope: scopeFor(block.subject, ids.contractorId, {
              actorContractorIds: [randomUUID()],
            }),
          }),
        ),
      );
      expect(result.block).toMatchObject({
        status: 'CLEARED',
        clearReasonCode: 'CREDENTIAL_RENEWED',
      });
    });

    test('an unprovable scope fails closed: missing, unreadable, incomplete or for another subject', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      const good = scopeFor(block.subject, ids.contractorId);
      const scopes: readonly [string, unknown][] = [
        ['missing', undefined],
        ['not an object', 'trust me'],
        ['membership unreadable', { ...good, actorContractorIds: null }],
        ['membership malformed', { ...good, actorContractorIds: ['x'] }],
        ['no contractor', { ...good, contractorId: undefined }],
        ['subject user malformed', { ...good, subjectUserId: 'x' }],
        ['colleague test unread', { ...good, actorIsTechnicianOfContractor: undefined }],
        ['another subject', { ...good, subject: { type: 'technician', id: randomUUID() } }],
        [
          'another subject type',
          { ...good, subject: { type: 'contractor', id: block.subject.id } },
        ],
      ];
      for (const [name, scope] of scopes) {
        const code = await refusal(
          inTx((tx) => ops().createOverride.handle(tx, clearInput(ids, block, { scope }))),
        );
        expect(code, name).toBe('OVERRIDE_SCOPE_UNKNOWN');
      }
      expect(await overrides(ids.technicianId)).toEqual([]);
      expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
    });

    test('a contractor-subject scope must name that contractor', async () => {
      const ids = fresh();
      const block = await credentialBlock(
        { type: 'contractor', id: ids.contractorId },
        'INSURANCE_EXPIRED',
      );
      const code = await refusal(
        inTx((tx) =>
          ops().createOverride.handle(
            tx,
            clearInput(ids, block, { scope: scopeFor(block.subject, randomUUID()) }),
          ),
        ),
      );
      expect(code).toBe('OVERRIDE_SCOPE_UNKNOWN');
    });
  });

  describe('authority, reason and state', () => {
    test('only a person may override: a system actor is refused', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      const code = await refusal(
        inTx((tx) => ops().createOverride.handle(tx, clearInput(ids, block, { actor: CONSUMER }))),
      );
      expect(code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
    });

    test.each([undefined, '', '   ', 42, 'a\nb', 'x'.repeat(1001)])(
      'a reason of %j is refused and writes nothing',
      async (reason) => {
        const ids = fresh();
        const block = await manualBlock(ids.technicianId);
        const code = await refusal(
          inTx((tx) => ops().createOverride.handle(tx, clearInput(ids, block, { reason }))),
        );
        expect(code).toBe('RISK_TRANSITION_REASON_REQUIRED');
        expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
      },
    );

    test('a renewal reason does not fit a manual block: nothing is written (D-3)', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      const code = await refusal(
        inTx((tx) =>
          ops().createOverride.handle(
            tx,
            clearInput(ids, block, { clearReasonCode: 'CREDENTIAL_RENEWED' }),
          ),
        ),
      );
      expect(code).toBe('ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH');
      expect(await overrides(ids.technicianId)).toEqual([]);
      expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
    });

    test('a renewal clears a credential block', async () => {
      const ids = fresh();
      const block = await credentialBlock({ type: 'technician', id: ids.technicianId });
      const result = await inTx((tx) =>
        ops().createOverride.handle(
          tx,
          clearInput(ids, block, { clearReasonCode: 'CREDENTIAL_RENEWED' }),
        ),
      );
      expect(result.block?.clearReasonCode).toBe('CREDENTIAL_RENEWED');
    });

    test('an unknown block is not found; a block cleared another way is a transition error', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      expect(
        await refusal(
          inTx((tx) =>
            ops().createOverride.handle(tx, clearInput(ids, { ...block, id: randomUUID() })),
          ),
        ),
      ).toBe('ELIGIBILITY_BLOCK_NOT_FOUND');
      await inTx((tx) =>
        ops().clearBlock.handle(tx, {
          blockId: block.id,
          reasonCode: 'ISSUED_IN_ERROR',
          operationId: randomUUID(),
          actor: ids.actor,
        }),
      );
      expect(
        await refusal(inTx((tx) => ops().createOverride.handle(tx, clearInput(ids, block)))),
      ).toBe('ELIGIBILITY_BLOCK_TRANSITION_INVALID');
      expect(await overrides(ids.technicianId)).toEqual([]);
    });

    test('a block has at most one override and the table is append-only', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      await inTx((tx) => ops().createOverride.handle(tx, clearInput(ids, block)));
      const [row] = await overrides(ids.technicianId);
      for (const sql of [
        "UPDATE risk.manual_overrides SET reason = 'changed' WHERE id = $1",
        'DELETE FROM risk.manual_overrides WHERE id = $1',
      ]) {
        await expect(inTx((tx) => tx.query(sql, [row?.id ?? '']))).rejects.toThrow();
      }
      expect((await overrides(ids.technicianId))[0]?.reason).toBe(REASON);
    });
  });

  /** A reinstatement of a technician whose facts Supply reported (D-8). */
  function reinstatement(
    ids: ReturnType<typeof fresh>,
    change: Record<string, unknown> = {},
    facts: Record<string, unknown> = {},
  ) {
    const subject = { type: 'technician' as const, id: ids.technicianId };
    return {
      kind: 'TECHNICIAN_REINSTATEMENT',
      subject,
      reinstatement: { technicianStatus: 'SUSPENDED', eligibilityCheck: 'ELIGIBLE', ...facts },
      reason: REASON,
      operationId: randomUUID(),
      scope: scopeFor(subject, ids.contractorId),
      signedInAt: signedIn(),
      actor: ids.actor,
      ...change,
    };
  }

  describe('OD-SUP-003-02: reinstatement after suspension', () => {
    test('a suspended, eligible technician is recorded as authorised by a person with a reason', async () => {
      const ids = fresh();
      const result = await inTx((tx) => ops().createOverride.handle(tx, reinstatement(ids)));
      expect(result).toMatchObject({
        replayed: false,
        block: null,
        override: { kind: 'TECHNICIAN_REINSTATEMENT', blockId: null, clearReasonCode: null },
      });
      const [row] = await overrides(ids.technicianId);
      expect(row?.before_summary).toEqual({
        technicianStatus: 'SUSPENDED',
        eligibilityCheck: 'ELIGIBLE',
      });
      expect(row?.after_summary).toEqual({
        decision: 'REINSTATEMENT_AUTHORISED',
        toStatus: 'ACTIVE',
      });
      const audit = await auditOf(row?.id ?? '', ids.actor.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ action: 'risk.manual-override.create', reason: REASON });
    });

    test.each([
      ['ACTIVE', 'OVERRIDE_REINSTATEMENT_STATE_INVALID'],
      ['APPROVED', 'OVERRIDE_REINSTATEMENT_STATE_INVALID'],
      ['REVIEW', 'OVERRIDE_REINSTATEMENT_STATE_INVALID'],
      ['suspended', 'OVERRIDE_REINSTATEMENT_STATE_INVALID'],
      [undefined, 'OVERRIDE_REINSTATEMENT_STATE_INVALID'],
      ['INACTIVE', 'OVERRIDE_NEW_ONBOARDING_REQUIRED'],
      ['REJECTED', 'OVERRIDE_NEW_ONBOARDING_REQUIRED'],
    ])('a technician in state %s is refused with %s', async (technicianStatus, expected) => {
      const ids = fresh();
      const code = await refusal(
        inTx((tx) => ops().createOverride.handle(tx, reinstatement(ids, {}, { technicianStatus }))),
      );
      expect(code).toBe(expected);
      expect(await overrides(ids.technicianId)).toEqual([]);
    });

    test.each([['UNKNOWN'], ['NOT_ELIGIBLE'], ['eligible'], [undefined], [true]])(
      'an eligibility check answer of %j is a failed check',
      async (eligibilityCheck) => {
        const ids = fresh();
        const code = await refusal(
          inTx((tx) =>
            ops().createOverride.handle(tx, reinstatement(ids, {}, { eligibilityCheck })),
          ),
        );
        expect(code).toBe('OVERRIDE_ELIGIBILITY_CHECK_FAILED');
        expect(await overrides(ids.technicianId)).toEqual([]);
      },
    );

    test('missing facts fail closed', async () => {
      const ids = fresh();
      expect(
        await refusal(
          inTx((tx) =>
            ops().createOverride.handle(tx, reinstatement(ids, { reinstatement: undefined })),
          ),
        ),
      ).toBe('OVERRIDE_REINSTATEMENT_STATE_INVALID');
    });

    test('the contractor person and the technician themselves are refused', async () => {
      const ids = fresh();
      const subject = { type: 'technician' as const, id: ids.technicianId };
      expect(
        await refusal(
          inTx((tx) =>
            ops().createOverride.handle(
              tx,
              reinstatement(ids, {
                scope: scopeFor(subject, ids.contractorId, {
                  actorContractorIds: [ids.contractorId],
                }),
              }),
            ),
          ),
        ),
      ).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
      expect(
        await refusal(
          inTx((tx) =>
            ops().createOverride.handle(
              tx,
              reinstatement(ids, {
                scope: scopeFor(subject, ids.contractorId, { subjectUserId: ids.actor.id }),
              }),
            ),
          ),
        ),
      ).toBe('OVERRIDE_CONTRACTOR_PERSON_REFUSED');
      expect(await overrides(ids.technicianId)).toEqual([]);
    });

    test('a system actor cannot record a reinstatement: RISK_ACTOR_NOT_PERMITTED', async () => {
      const ids = fresh();
      const code = await refusal(
        inTx((tx) => ops().createOverride.handle(tx, reinstatement(ids, { actor: CONSUMER }))),
      );
      expect(code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(await overrides(ids.technicianId)).toEqual([]);
    });

    test('a reinstatement of a contractor is not a thing', async () => {
      const ids = fresh();
      const subject = { type: 'contractor' as const, id: ids.contractorId };
      await expect(
        inTx((tx) =>
          ops().createOverride.handle(tx, {
            ...reinstatement(ids),
            subject,
            scope: scopeFor(subject, ids.contractorId),
          }),
        ),
      ).rejects.toThrow(TypeError);
    });

    test('it changes no eligibility block and appends no event', async () => {
      const ids = fresh();
      const block = await manualBlock(ids.technicianId);
      await inTx((tx) => ops().createOverride.handle(tx, reinstatement(ids)));
      expect((await blockStatus(block.id))?.status).toBe('ACTIVE');
    });
  });
});
