import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, QueryRow, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import type { Outbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createTrustRiskApplication } from '../../contracts/application.js';
import {
  ELIGIBILITY_BLOCK_ALREADY_ACTIVE,
  ELIGIBILITY_BLOCK_NOT_FOUND,
  ELIGIBILITY_BLOCK_TRANSITION_INVALID,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_TRANSITION_REASON_REQUIRED,
  RISK_WRITE_REJECTED,
} from '../../domain/errors/risk-errors.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { USER } from '../../domain/value-objects/fixtures.test-support.js';
import {
  appRejection,
  connectTestDatabase,
  rejection,
} from '../../infrastructure/repositories/risk.test-support.js';
import { inRequest, inUnitOfWork } from './application.integration.test-support.js';
import {
  ELIGIBILITY_BLOCK_CLEAR,
  ELIGIBILITY_BLOCK_CREATE,
  ELIGIBILITY_BLOCK_READ,
} from './permissions.js';
import {
  journalingAudit,
  observed,
  operations,
  repositoryOutbox,
} from './operations.test-support.js';

/**
 * FIX-RISK-010 decisions D-3, D-4 and D-11 against a real PostgreSQL: `CreateEligibilityBlock`,
 * `ClearEligibilityBlock` and `GetEligibilityBlocks` in the caller's transaction. Create and clear
 * each write their audit row and append their event after the state change, a replay writes and
 * appends nothing, a failing audit write or append rolls the block back, clearing is audited with
 * before and after and the closed reason code, and the negative authorization cases hold: a person
 * may only create a manual block, only the credential consumer may create a credential block, no
 * system actor clears, and every refusal reads and writes nothing. Each test uses fresh subjects.
 */

const CONSUMER_ID: string = systemActorId('trust-risk.credential-expired', SYSTEM_ACTORS);
const OTHER_SYSTEM_ID = systemActorId('trust-risk.safety-escalated', SYSTEM_ACTORS);
const CONSUMER = { type: 'system' as const, id: CONSUMER_ID };
/** FIX-RISK-014 review item 2: the one-ACTIVE-manual-block migration, whatever number it carries. */
const MIGRATIONS = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../platform/database/migrations',
);
const MIGRATION_ONE_ACTIVE_MANUAL = join(
  MIGRATIONS,
  readdirSync(MIGRATIONS).find((name) =>
    name.endsWith('_risk-eligibility-block-one-active-manual.sql'),
  ) ?? 'missing.sql',
);

interface BlockRow extends QueryRow {
  readonly id: string;
  readonly status: string;
  readonly reason_code: string;
  readonly version: number;
  readonly clear_reason_code: string | null;
}

describe('FIX-RISK-010 the eligibility block commands against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const view = observed();
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const ops = (outbox: Outbox = repositoryOutbox(), audit = journalingAudit) =>
    operations(view, { declared: createDeclaredPolicies([]), outbox, audit });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>) => inRequest(db(), work);

  const manual = (subjectId: string, change: Record<string, unknown> = {}) => ({
    subject: { type: 'technician', id: subjectId },
    reasonCode: 'MANUAL_STAFF_BLOCK',
    reason: 'Blocked by staff for this test',
    operationId: randomUUID(),
    actor: USER,
    ...change,
  });
  const rowsOf = (subjectId: string) =>
    inTx(
      async (tx) =>
        (
          await tx.query<BlockRow>(
            'SELECT id, status, reason_code, version, clear_reason_code FROM risk.eligibility_blocks WHERE subject_id = $1 ORDER BY created_at, id',
            [subjectId],
          )
        ).rows,
    );
  const outboxOf = (blockId: string) => readOutboxEvents(db(), { aggregateId: blockId });
  const auditOf = async (blockId: string, actorId: string = USER.id) =>
    (await readAuditEvents(db(), { actorId })).filter((row) => row.resource_id === blockId);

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

  test('the descriptors name their permissions and resources', () => {
    const { createBlock, clearBlock, getBlocks } = ops();
    expect(createBlock.permission).toBe(ELIGIBILITY_BLOCK_CREATE);
    expect(clearBlock.permission).toBe(ELIGIBILITY_BLOCK_CLEAR);
    expect(getBlocks.permission).toBe(ELIGIBILITY_BLOCK_READ);
    const id = randomUUID();
    expect(createBlock.resource(manual(id) as never)).toBeUndefined();
    expect(getBlocks.resource({ subject: { type: 'technician', id } })).toBeUndefined();
    expect(clearBlock.resource({ blockId: id.toUpperCase() } as never)).toEqual({
      type: 'eligibility_block',
      id,
    });
    expect(() => clearBlock.resource({ blockId: 'x' } as never)).toThrow(TypeError);
  });

  describe('CreateEligibilityBlock', () => {
    test('a person creates a manual block with its audit row and event', async () => {
      const subjectId = randomUUID();
      const { block, replayed } = await inTx((tx) =>
        ops().createBlock.handle(tx, manual(subjectId)),
      );
      expect(replayed).toBe(false);
      expect(block).toMatchObject({
        subject: { type: 'technician', id: subjectId },
        reasonCode: 'MANUAL_STAFF_BLOCK',
        status: 'ACTIVE',
        clearReasonCode: null,
        clearedAt: null,
        version: 1,
      });
      expect(JSON.stringify(block)).not.toContain('operation');
      const events = await outboxOf(block.id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event_type: 'fixora.trust_risk.eligibility_block_created',
        actor_type: 'user',
        actor_id: USER.id,
      });
      expect(events[0]?.payload_json).toMatchObject({
        reason_code: 'MANUAL_STAFF_BLOCK',
        cause_id: null,
        source_event_id: null,
      });
      const audit = await auditOf(block.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        action: 'risk.eligibility-block.create',
        resource_type: 'eligibility_block',
        // FIX-RISK-014 D-3: the person's reason is in the audit row, and only there
        reason: 'Blocked by staff for this test',
      });
      expect(JSON.stringify(block)).not.toContain('Blocked by staff');
      expect(JSON.stringify(events[0]?.payload_json)).not.toContain('Blocked by staff');
      expect(audit[0]?.after_summary).toEqual({
        status: 'ACTIVE',
        reasonCode: 'MANUAL_STAFF_BLOCK',
        subjectType: 'technician',
      });
    });

    test('a replay by operation id returns the block and writes no audit row and no event', async () => {
      const subjectId = randomUUID();
      const input = manual(subjectId);
      const first = await inTx((tx) => ops().createBlock.handle(tx, input));
      const again = await inTx((tx) => ops().createBlock.handle(tx, input));
      expect(again.replayed).toBe(true);
      expect(again.block.id).toBe(first.block.id);
      expect(await rowsOf(subjectId)).toHaveLength(1);
      expect(await outboxOf(first.block.id)).toHaveLength(1);
      expect(await auditOf(first.block.id)).toHaveLength(1);
    });

    test('the credential consumer creates a credential block, and only a credential one', async () => {
      const subjectId = randomUUID();
      const input = manual(subjectId, {
        reasonCode: 'CREDENTIAL_EXPIRED',
        causeId: randomUUID(),
        actor: CONSUMER,
      });
      const { block } = await inTx((tx) => ops().createBlock.handle(tx, input));
      expect(block.reasonCode).toBe('CREDENTIAL_EXPIRED');
      expect(await auditOf(block.id, CONSUMER_ID)).toHaveLength(1);
    });

    test.each([
      ['a person with a credential reason code', { reasonCode: 'CREDENTIAL_EXPIRED' }],
      ['a person with an insurance reason code', { reasonCode: 'INSURANCE_EXPIRED' }],
      ['the credential consumer with the manual reason code', { actor: CONSUMER }],
      [
        'another registered system actor with a credential reason code',
        { reasonCode: 'CREDENTIAL_EXPIRED', actor: { type: 'system', id: OTHER_SYSTEM_ID } },
      ],
      [
        'another registered system actor with the manual reason code',
        { actor: { type: 'system', id: OTHER_SYSTEM_ID } },
      ],
    ])('refuses %s as RISK_ACTOR_NOT_PERMITTED and writes nothing', async (_name, change) => {
      const subjectId = randomUUID();
      const outbox = repositoryOutbox();
      const before = view.counts('trust_risk.command.failed').length;
      const error = await appRejection(
        inTx((tx) => ops(outbox).createBlock.handle(tx, manual(subjectId, change) as never)),
      );
      expect(error.code).toBe(RISK_ACTOR_NOT_PERMITTED.code);
      expect(await rowsOf(subjectId)).toEqual([]);
      expect(view.counts('trust_risk.command.failed').length).toBeGreaterThan(before);
    });

    test.each([
      ['an anonymous actor', { actor: { type: 'system', id: SYSTEM_ACTORS.entries[0]?.actor_id } }],
      ['an unregistered system actor', { actor: { type: 'system', id: randomUUID() } }],
      ['no actor', { actor: undefined }],
      ['an unknown reason code', { reasonCode: 'CREDENTIAL_REVOKED' }],
      ['an unknown subject type', { subject: { type: 'household', id: randomUUID() } }],
    ])('refuses %s before any write', async (_name, change) => {
      const subjectId = randomUUID();
      const input = manual(subjectId, change);
      await expect(inTx((tx) => ops().createBlock.handle(tx, input as never))).rejects.toThrow();
      expect(await rowsOf(subjectId)).toEqual([]);
    });

    // FIX-RISK-014 D-3: a person's reason is required, checked before any write
    test.each([
      ['no reason', { reason: undefined }],
      ['a blank reason', { reason: '   ' }],
      ['a reason with a control character', { reason: 'line\u0007bell' }],
      ['a reason that is not text', { reason: 42 }],
    ])(
      'refuses a person with %s as RISK_TRANSITION_REASON_REQUIRED and writes nothing',
      async (_name, change) => {
        const subjectId = randomUUID();
        const audits = (await readAuditEvents(db(), { actorId: USER.id })).length;
        const error = await appRejection(
          inTx((tx) => ops().createBlock.handle(tx, manual(subjectId, change) as never)),
        );
        expect(error.code).toBe(RISK_TRANSITION_REASON_REQUIRED.code);
        expect(await rowsOf(subjectId)).toEqual([]);
        expect(await readAuditEvents(db(), { actorId: USER.id })).toHaveLength(audits);
      },
    );

    test('the credential consumer needs no reason, and its audit row carries none', async () => {
      const subjectId = randomUUID();
      const { block } = await inTx((tx) =>
        ops().createBlock.handle(
          tx,
          manual(subjectId, {
            reasonCode: 'CREDENTIAL_EXPIRED',
            causeId: randomUUID(),
            actor: CONSUMER,
            reason: undefined,
          }) as never,
        ),
      );
      const audit = await auditOf(block.id, CONSUMER_ID);
      expect(audit).toHaveLength(1);
      expect(audit[0]?.reason).toBeNull();
    });

    test('D-5: an operation id stored by another person is RISK_WRITE_REJECTED, nothing written', async () => {
      const subjectId = randomUUID();
      const input = manual(subjectId);
      await inTx((tx) => ops().createBlock.handle(tx, input));
      const other = { type: 'user', id: randomUUID() };
      const error = await appRejection(
        inTx((tx) => ops().createBlock.handle(tx, { ...input, actor: other })),
      );
      expect(error.code).toBe(RISK_WRITE_REJECTED.code);
      expect(await rowsOf(subjectId)).toHaveLength(1);
      expect(await readAuditEvents(db(), { actorId: other.id })).toEqual([]);
    });

    // FIX-RISK-014 review item 2: one ACTIVE manual staff block per subject, held by the index of 0086
    test('a second manual block on a subject with one ACTIVE is ELIGIBILITY_BLOCK_ALREADY_ACTIVE; nothing written', async () => {
      const subjectId = randomUUID();
      const first = await inTx((tx) => ops().createBlock.handle(tx, manual(subjectId)));
      const audits = (await readAuditEvents(db(), { actorId: USER.id })).length;
      const error = await appRejection(
        inTx((tx) => ops().createBlock.handle(tx, manual(subjectId))),
      );
      expect(error.code).toBe(ELIGIBILITY_BLOCK_ALREADY_ACTIVE.code);
      expect(await rowsOf(subjectId)).toHaveLength(1);
      expect(await readAuditEvents(db(), { actorId: USER.id })).toHaveLength(audits);
      expect(await outboxOf(first.block.id)).toHaveLength(1);
      // the same operation id again is still a replay of the first create
      const input = manual(randomUUID());
      const made = await inTx((tx) => ops().createBlock.handle(tx, input));
      const again = await inTx((tx) => ops().createBlock.handle(tx, input));
      expect([again.replayed, again.block.id]).toEqual([true, made.block.id]);
    });

    test('two simultaneous manual creates on one subject: exactly one succeeds', async () => {
      const subjectId = randomUUID();
      const results = await Promise.allSettled([
        inTx((tx) => ops().createBlock.handle(tx, manual(subjectId))),
        inTx((tx) => ops().createBlock.handle(tx, manual(subjectId))),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const refused = results.find((result) => result.status === 'rejected');
      expect(refused?.status === 'rejected' && (refused.reason as { code?: string }).code).toBe(
        ELIGIBILITY_BLOCK_ALREADY_ACTIVE.code,
      );
      expect(await rowsOf(subjectId)).toHaveLength(1);
    });

    test('0086 fails safely: over two ACTIVE manual blocks of one subject the index build is refused and nothing changes', async () => {
      const subjectId = randomUUID();
      const indexSql = readFileSync(MIGRATION_ONE_ACTIVE_MANUAL, 'utf8')
        .split('\n')
        .filter((line) => !line.startsWith('--'))
        .join('\n');
      await expect(
        db().transaction(async (tx) => {
          await tx.query('DROP INDEX risk.eligibility_blocks_active_manual_key');
          for (let i = 0; i < 2; i += 1) {
            await tx.query(
              "INSERT INTO risk.eligibility_blocks (subject_type, subject_id, reason_code, operation_id, created_by_actor_type, created_by_actor_id) VALUES ('technician', $1, 'MANUAL_STAFF_BLOCK', $2, 'user', $3)",
              [subjectId, randomUUID(), USER.id],
            );
          }
          await tx.query(indexSql);
        }),
      ).rejects.toThrow();
      // the transaction rolled back: the index stands and no row was kept
      expect(await rowsOf(subjectId)).toEqual([]);
      const [index] = (
        await inTx((tx) =>
          tx.query<{ n: string }>(
            "SELECT count(*)::text AS n FROM pg_indexes WHERE schemaname = 'risk' AND indexname = 'eligibility_blocks_active_manual_key'",
          ),
        )
      ).rows;
      expect(index?.n).toBe('1');
    });

    test('a credential block does not stop a manual one, and a cleared manual block allows a new one', async () => {
      const subjectId = randomUUID();
      await inTx((tx) =>
        ops().createBlock.handle(
          tx,
          manual(subjectId, {
            reasonCode: 'CREDENTIAL_EXPIRED',
            causeId: randomUUID(),
            actor: CONSUMER,
            reason: undefined,
          }) as never,
        ),
      );
      const { block } = await inTx((tx) => ops().createBlock.handle(tx, manual(subjectId)));
      await inTx((tx) =>
        ops().clearBlock.handle(tx, {
          blockId: block.id,
          reasonCode: 'ISSUED_IN_ERROR',
          operationId: randomUUID(),
          actor: USER,
        }),
      );
      const again = await inTx((tx) => ops().createBlock.handle(tx, manual(subjectId)));
      expect(again.replayed).toBe(false);
      expect((await rowsOf(subjectId)).map((row) => row.status).sort()).toEqual([
        'ACTIVE',
        'ACTIVE',
        'CLEARED',
      ]);
    });

    test('a failing audit write or outbox append rolls the block back', async () => {
      const subjectId = randomUUID();
      await expect(
        inTx((tx) =>
          ops(repositoryOutbox(), () =>
            Promise.reject(new Error('fixture: audit failed')),
          ).createBlock.handle(tx, manual(subjectId)),
        ),
      ).rejects.toThrow('fixture: audit failed');
      expect(await rowsOf(subjectId)).toEqual([]);
      const failing: Outbox = { append: () => Promise.reject(new Error('fixture: append failed')) };
      await expect(
        inTx((tx) => ops(failing).createBlock.handle(tx, manual(subjectId))),
      ).rejects.toThrow('fixture: append failed');
      expect(await rowsOf(subjectId)).toEqual([]);
    });

    test('a log line holds the closed codes and never the subject', async () => {
      view.clear();
      const subjectId = randomUUID();
      await inTx((tx) => ops().createBlock.handle(tx, manual(subjectId)));
      const lines = JSON.stringify(view.sink.records);
      expect(lines).toContain('MANUAL_STAFF_BLOCK');
      expect(lines).not.toContain(subjectId);
      // FIX-RISK-014 D-3: never the reason text
      expect(lines).not.toContain('Blocked by staff');
    });
  });

  describe('ClearEligibilityBlock', () => {
    const made = async (subjectId = randomUUID()) =>
      (await inTx((tx) => ops().createBlock.handle(tx, manual(subjectId)))).block;
    const clearInput = (blockId: string, change: Record<string, unknown> = {}) => ({
      blockId,
      reasonCode: 'MANUAL_STAFF_CLEAR',
      operationId: randomUUID(),
      actor: USER,
      ...change,
    });

    test('a person clears an ACTIVE block: audited with before and after, one event', async () => {
      const subjectId = randomUUID();
      const block = await made(subjectId);
      const { block: cleared, replayed } = await inTx((tx) =>
        ops().clearBlock.handle(tx, clearInput(block.id)),
      );
      expect(replayed).toBe(false);
      expect(cleared).toMatchObject({
        id: block.id,
        status: 'CLEARED',
        clearReasonCode: 'MANUAL_STAFF_CLEAR',
        version: 2,
      });
      expect(cleared.clearedAt).toEqual(expect.any(String));
      expect(await rowsOf(subjectId)).toMatchObject([{ status: 'CLEARED', version: 2 }]);
      const audit = (await auditOf(block.id)).filter((row) => row.action.endsWith('.clear'));
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        action: 'risk.eligibility-block.clear',
        resource_type: 'eligibility_block',
        actor_id: USER.id,
        reason: 'MANUAL_STAFF_CLEAR',
      });
      expect(audit[0]?.before_summary).toEqual({
        status: 'ACTIVE',
        reasonCode: 'MANUAL_STAFF_BLOCK',
      });
      expect(audit[0]?.after_summary).toEqual({
        status: 'CLEARED',
        reasonCode: 'MANUAL_STAFF_BLOCK',
        clearReasonCode: 'MANUAL_STAFF_CLEAR',
      });
      const events = (await outboxOf(block.id)).filter((e) => e.event_type.endsWith('cleared'));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ actor_type: 'user', actor_id: USER.id });
      expect(events[0]?.payload_json).toMatchObject({
        eligibility_block_id: block.id,
        clear_reason_code: 'MANUAL_STAFF_CLEAR',
        status: 'CLEARED',
      });
    });

    test('FIX-RISK-012 D-3: a renewal clears only a credential block; a mismatched pair writes nothing', async () => {
      const subjectId = randomUUID();
      const block = await made(subjectId);
      const rejected = await inTx((tx) =>
        ops().clearBlock.handle(tx, clearInput(block.id, { reasonCode: 'CREDENTIAL_RENEWED' })),
      ).catch((error: unknown) => error);
      expect(rejected).toMatchObject({
        code: 'ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH',
        details: {
          block_reason_code: 'MANUAL_STAFF_BLOCK',
          clear_reason_code: 'CREDENTIAL_RENEWED',
        },
      });
      expect(await rowsOf(subjectId)).toMatchObject([{ status: 'ACTIVE', version: 1 }]);
      expect((await auditOf(block.id)).filter((row) => row.action.endsWith('.clear'))).toEqual([]);
      expect((await outboxOf(block.id)).filter((e) => e.event_type.endsWith('cleared'))).toEqual(
        [],
      );
      // the same block clears for a reason that fits it
      await inTx((tx) =>
        ops().clearBlock.handle(tx, clearInput(block.id, { reasonCode: 'ISSUED_IN_ERROR' })),
      );
      expect(await rowsOf(subjectId)).toMatchObject([{ status: 'CLEARED' }]);
    });

    test('the same clear operation again is a replay: no second audit row, no second event', async () => {
      const block = await made();
      const input = clearInput(block.id);
      await inTx((tx) => ops().clearBlock.handle(tx, input));
      const again = await inTx((tx) => ops().clearBlock.handle(tx, input));
      expect(again.replayed).toBe(true);
      expect((await auditOf(block.id)).filter((row) => row.action.endsWith('.clear'))).toHaveLength(
        1,
      );
      expect(
        (await outboxOf(block.id)).filter((e) => e.event_type.endsWith('cleared')),
      ).toHaveLength(1);
    });

    test('clearing a CLEARED block under another operation is ELIGIBILITY_BLOCK_TRANSITION_INVALID', async () => {
      const block = await made();
      await inTx((tx) => ops().clearBlock.handle(tx, clearInput(block.id)));
      const error = await appRejection(
        inTx((tx) => ops().clearBlock.handle(tx, clearInput(block.id))),
      );
      expect(error.code).toBe(ELIGIBILITY_BLOCK_TRANSITION_INVALID.code);
    });

    test('an unknown block is ELIGIBILITY_BLOCK_NOT_FOUND', async () => {
      const error = await appRejection(
        inTx((tx) => ops().clearBlock.handle(tx, clearInput(randomUUID()))),
      );
      expect(error.code).toBe(ELIGIBILITY_BLOCK_NOT_FOUND.code);
    });

    test.each([
      ['the credential consumer', CONSUMER],
      ['another registered system actor', { type: 'system', id: OTHER_SYSTEM_ID }],
    ])(
      '%s cannot clear a block: RISK_ACTOR_NOT_PERMITTED, and the block stays ACTIVE',
      async (_n, actor) => {
        const subjectId = randomUUID();
        const block = await made(subjectId);
        const error = await appRejection(
          inTx((tx) => ops().clearBlock.handle(tx, clearInput(block.id, { actor }))),
        );
        expect(error.code).toBe(RISK_ACTOR_NOT_PERMITTED.code);
        expect(await rowsOf(subjectId)).toMatchObject([{ status: 'ACTIVE', version: 1 }]);
        expect((await outboxOf(block.id)).filter((e) => e.event_type.endsWith('cleared'))).toEqual(
          [],
        );
      },
    );

    test.each([
      ['an unknown clear reason', { reasonCode: 'BECAUSE' }],
      ['a block reason as the clear reason', { reasonCode: 'MANUAL_STAFF_BLOCK' }],
      ['no operation id', { operationId: undefined }],
      ['an anonymous actor', { actor: { type: 'system', id: SYSTEM_ACTORS.entries[0]?.actor_id } }],
    ])('refuses %s before any write and leaves the block ACTIVE', async (_name, change) => {
      const subjectId = randomUUID();
      const block = await made(subjectId);
      await expect(
        inTx((tx) => ops().clearBlock.handle(tx, clearInput(block.id, change) as never)),
      ).rejects.toThrow();
      expect(await rowsOf(subjectId)).toMatchObject([{ status: 'ACTIVE', version: 1 }]);
    });

    test('a failing audit write rolls the clear back; the block stays ACTIVE', async () => {
      const subjectId = randomUUID();
      const block = await made(subjectId);
      await expect(
        inTx((tx) =>
          ops(repositoryOutbox(), () =>
            Promise.reject(new Error('fixture: audit failed')),
          ).clearBlock.handle(tx, clearInput(block.id)),
        ),
      ).rejects.toThrow('fixture: audit failed');
      expect(await rowsOf(subjectId)).toMatchObject([{ status: 'ACTIVE', version: 1 }]);
    });
  });

  describe('GetEligibilityBlocks through the application entry', () => {
    test('returns the blocks of one subject, with no cause or operation id, and audits the read with a count', async () => {
      const application = createTrustRiskApplication({
        database: db(),
        declared: createDeclaredPolicies([]),
        logger: view.logger,
        telemetry: view.telemetry,
        outbox: repositoryOutbox(),
        audit: journalingAudit,
      });
      const subjectId = randomUUID();
      const subject = { type: 'technician', id: subjectId };
      const first = await inTx((tx) =>
        application.commands.createEligibilityBlock(tx, manual(subjectId)),
      );
      await inTx((tx) =>
        application.commands.clearEligibilityBlock(tx, {
          blockId: first.block.id,
          reasonCode: 'ISSUED_IN_ERROR',
          operationId: randomUUID(),
          actor: USER,
        }),
      );
      // FIX-RISK-014 review item 2: a new manual block only once the first is cleared
      await inTx((tx) => application.commands.createEligibilityBlock(tx, manual(subjectId)));
      const reader = randomUUID();
      const result = await inUnitOfWork(() =>
        application.queries.getEligibilityBlocks({ subject, actor: { type: 'user', id: reader } }),
      );
      expect(result.blocks).toHaveLength(2);
      expect(result.blocks.map((b) => b.status).sort()).toEqual(['ACTIVE', 'CLEARED']);
      const text = JSON.stringify(result);
      expect(text).not.toContain('operation');
      expect(text).not.toContain('cause');
      const audit = (await readAuditEvents(db(), { actorId: reader })).filter(
        (row) => row.resource_id === subjectId,
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ action: 'risk.eligibility-block.read' });
      expect(audit[0]?.after_summary).toEqual({ count: 2 });
      expect(
        await rejection(
          inUnitOfWork(() =>
            application.queries.getEligibilityBlocks({
              subject: { type: 'household', id: subjectId },
              actor: { type: 'user', id: reader },
            }),
          ),
        ),
      ).toBeInstanceOf(TypeError);
    });

    test('the application entry requires an outbox', () => {
      expect(() =>
        createTrustRiskApplication({
          database: db(),
          declared: createDeclaredPolicies([]),
          logger: view.logger,
          telemetry: view.telemetry,
        } as never),
      ).toThrow(TypeError);
    });
  });
});
