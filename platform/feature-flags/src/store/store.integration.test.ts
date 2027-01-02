import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { createFlagCatalog } from '../catalog.js';
import { defineFlag } from '../definition.js';
import { resolveFlag } from '../resolve.js';
import type { FlagRule } from '../state.js';
import { FLAG_AUDIT_ACTIONS, createFlagCommands, rulesDigest } from './commands.js';
import { createPostgresFlagSource } from './postgres-source.js';
import { createFlagReads } from './reads.js';

/**
 * FIX-PLAT-010 over a real PostgreSQL (plan section 3): migration `0111` (with `0002` for the audit
 * rows), the governed write path, the staff list and the cached PostgreSQL source, against the
 * dedicated test database named by `DATABASE_URL` under the shared marker guard. Each named rule of
 * the plan has its test here: the second person (command and CHECK), the expected version, one
 * open rollout per flag, rollback as a new version, the declared-flags-only rule, the five
 * targeting dimensions (code and CHECK), append-only versions with no gap, a rollout decided once,
 * no stored default, and an unreadable store resolving off.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') {
    throw new Error(
      'DATABASE_URL must name the dedicated integration-test database; the FIX-PLAT-010 store suite fails closed without it',
    );
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const logger = () =>
  createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });

const NEW_FLOW = defineFlag({
  key: 'TEST_NEW_FLOW',
  owner: 'FIX-PLAT-010',
  description: 'A flag the store suite declares.',
});
const OTHER = defineFlag({
  key: 'TEST_OTHER_FLOW',
  owner: 'FIX-PLAT-010',
  description: 'A second declared flag.',
});
const catalog = createFlagCatalog([NEW_FLOW, OTHER]);
/**
 * The staff-grant port as Customer & Identity answers it (D-16), stubbed: a user is eligible unless
 * the test removes them; every call is recorded so the suite sees which check ran for whom.
 */
const grantCalls: string[] = [];
const noLongerProposer = new Set<string>();
const noLongerDecider = new Set<string>();
const commands = createFlagCommands({
  catalog,
  staffGrants: {
    lockApproverGrant: (_tx, userId) => {
      grantCalls.push(`decide:${userId}`);
      return Promise.resolve(!noLongerDecider.has(userId));
    },
    proposerStillEligible: (_tx, userId) => {
      grantCalls.push(`propose:${userId}`);
      return Promise.resolve(!noLongerProposer.has(userId));
    },
  },
});

const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const alice = { type: 'user', userId: ALICE } as const;
const bob = { type: 'user', userId: BOB } as const;

const MARKET_ON: FlagRule[] = [{ target: { market: 'houston' }, enabled: true }];
const HALF: FlagRule[] = [{ target: { environment: 'staging' }, enabled: true, percentage: 50 }];

describe('FIX-PLAT-010 the flag store over PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not open');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not ready');
    return admin;
  };
  let n = 0;
  const inRequest = <T>(fn: () => Promise<T>) => {
    n += 1;
    return runWithContext(
      { correlation_id: `flag-correlation-${String(n)}`, request_id: `flag-request-${String(n)}` },
      fn,
    );
  };
  const propose = (actor: typeof alice | typeof bob, flagKey: string, body: unknown) =>
    inRequest(() =>
      db().transaction((tx) => commands.proposeFlagRollout(tx, { actor, flagKey, body })),
    );
  const approve = (
    actor: typeof alice | typeof bob,
    flagKey: string,
    rolloutId: string,
    reason = 'second look done',
  ) =>
    inRequest(() =>
      db().transaction((tx) =>
        commands.approveFlagRollout(tx, { actor, flagKey, rolloutId, body: { reason } }),
      ),
    );
  const decline = (actor: typeof alice | typeof bob, flagKey: string, rolloutId: string) =>
    inRequest(() =>
      db().transaction((tx) =>
        commands.declineFlagRollout(tx, {
          actor,
          flagKey,
          rolloutId,
          body: { reason: 'not now' },
        }),
      ),
    );
  /** Proposed by Alice, approved by Bob: the flag's next version. */
  const apply = async (flagKey: string, expected: number, rules: FlagRule[]) => {
    const proposed = await propose(alice, flagKey, {
      kind: 'change',
      ...(expected === 0 ? {} : { expected_version: expected }),
      rules,
      reason: 'roll out',
    });
    return approve(bob, flagKey, proposed.data.feature_flag_rollout_id);
  };
  const states = () =>
    adm().rows<{ flag: string; version: number; rules: unknown }>(
      'SELECT flag, version, rules FROM platform.feature_flags ORDER BY flag, version',
    );
  const audits = () =>
    adm().rows<{
      action: string;
      actor_id: string;
      reason: string | null;
      resource_type: string;
      before_summary: Record<string, unknown> | null;
      after_summary: Record<string, unknown>;
    }>(
      "SELECT action, actor_id, reason, resource_type, before_summary, after_summary FROM platform.audit_events WHERE action LIKE 'platform.feature_flag.%' ORDER BY occurred_at, audit_id",
    );
  const sqlRefusal = async (sql: string, params: readonly string[] = []) => {
    try {
      await adm().rows(sql, params);
    } catch (error) {
      let current: unknown = error;
      for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
        const constraint = (current as { constraint?: unknown }).constraint;
        if (typeof constraint === 'string') return constraint;
        current = current.cause;
      }
      return 'refused without a constraint name';
    }
    return 'accepted';
  };

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: logger(),
    });
    admin = createDatabaseTestAdmin(database, {
      migrations: [
        migrationSql('0002_audit-events.sql'),
        migrationSql('0111_platform-feature-flags.sql'),
      ],
      tables: ['platform.audit_events', 'platform.feature_flags', 'platform.feature_flag_rollouts'],
      functions: [
        'platform.audit_events_append_only()',
        'platform.feature_flag_rollouts_guard()',
        'platform.feature_flag_rules_valid(jsonb)',
        'platform.feature_flags_guard()',
      ],
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  beforeEach(async () => {
    // both tables are append-only or decided once even for their owner: a fresh schema per test
    grantCalls.length = 0;
    noLongerProposer.clear();
    noLongerDecider.clear();
    await adm().tearDown();
    await adm().setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('no default is stored: the migration inserts no state, and no column holds a default or an enabled value', async () => {
    expect(await states()).toEqual([]);
    expect(await adm().rows('SELECT id FROM platform.feature_flag_rollouts', [])).toEqual([]);
    const columns = await adm().rows<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'platform' AND table_name = 'feature_flags' ORDER BY ordinal_position",
    );
    expect(columns.map((row) => row.column_name)).toEqual([
      'flag',
      'version',
      'rules',
      'rollout_id',
      'created_at',
    ]);
    // a declared flag with no state resolves off
    const source = createPostgresFlagSource({ database: db(), catalog, cacheTtlMs: 0 });
    const resolution = await resolveFlag(
      { flag: NEW_FLOW, context: { environment: 'staging', market: 'houston' } },
      { source },
    );
    expect(resolution).toMatchObject({ enabled: false, reason: 'no-state' });
  });

  test('propose then approve by a second person: version 1, resolved by the source, two audit rows with reason and expected version', async () => {
    const proposed = await propose(alice, NEW_FLOW.key, {
      kind: 'change',
      rules: MARKET_ON,
      reason: 'pilot market first',
    });
    expect(proposed).toMatchObject({
      outcome: 'created',
      data: { flag_key: NEW_FLOW.key, kind: 'change', expected_version: 0, status: 'PROPOSED' },
    });
    // nothing changes until the approval
    expect(await states()).toEqual([]);
    const approved = await approve(bob, NEW_FLOW.key, proposed.data.feature_flag_rollout_id);
    expect(approved.data).toMatchObject({
      status: 'APPROVED',
      decided_by: BOB,
      proposed_by: ALICE,
      applied_version: 1,
    });
    expect(await states()).toEqual([{ flag: NEW_FLOW.key, version: 1, rules: MARKET_ON }]);
    const source = createPostgresFlagSource({ database: db(), catalog, cacheTtlMs: 0 });
    expect(await source.flagState(NEW_FLOW.key, new Date())).toEqual({
      flag: NEW_FLOW.key,
      version: '1',
      rules: MARKET_ON,
    });
    const on = await resolveFlag(
      { flag: NEW_FLOW, context: { environment: 'staging', market: 'houston' } },
      { source },
    );
    expect(on).toMatchObject({ enabled: true, reason: 'rule-on', version: '1' });
    const rows = await audits();
    expect(rows.map((row) => [row.action, row.actor_id, row.reason])).toEqual([
      [FLAG_AUDIT_ACTIONS.propose, ALICE, 'pilot market first'],
      [FLAG_AUDIT_ACTIONS.approve, BOB, 'second look done'],
    ]);
    expect(rows[0]?.resource_type).toBe('feature_flag_rollout');
    expect(rows[1]?.after_summary).toMatchObject({
      flag: NEW_FLOW.key,
      expected_version: 0,
      applied_version: 1,
      version: 1,
      rule_count: 1,
      rules_sha256: rulesDigest(MARKET_ON),
    });
    expect(rows[1]?.before_summary).toMatchObject({ version: 0, status: 'PROPOSED' });
  });

  test('second person: the proposer cannot approve their own rollout (command), and the CHECK refuses it in the table', async () => {
    const proposed = await propose(alice, NEW_FLOW.key, {
      kind: 'change',
      rules: MARKET_ON,
      reason: 'try',
    });
    const id = proposed.data.feature_flag_rollout_id;
    await expect(approve(alice, NEW_FLOW.key, id)).rejects.toMatchObject({
      code: 'FEATURE_FLAG_SECOND_PERSON_REQUIRED',
    });
    expect(await states()).toEqual([]);
    expect(
      await sqlRefusal(
        "UPDATE platform.feature_flag_rollouts SET status = 'APPROVED', decided_by = proposed_by, decided_at = now(), applied_version = 1, version = version + 1 WHERE id = $1",
        [id],
      ),
    ).toBe('feature_flag_rollouts_second_person_check');
    // still open, so another person can decide it
    await expect(approve(bob, NEW_FLOW.key, id)).resolves.toMatchObject({
      data: { status: 'APPROVED' },
    });
  });

  test('every state belongs to an approved rollout: a state with no approved rollout is refused by the foreign key', async () => {
    const proposed = await propose(alice, NEW_FLOW.key, {
      kind: 'change',
      rules: MARKET_ON,
      reason: 'try',
    });
    expect(
      await sqlRefusal(
        "INSERT INTO platform.feature_flags (flag, version, rules, rollout_id) VALUES ($1, 1, '[]'::jsonb, $2)",
        [NEW_FLOW.key, proposed.data.feature_flag_rollout_id],
      ),
    ).toBe('feature_flags_rollout_fkey');
  });

  test('expected version: a stale proposal is VERSION_CONFLICT naming the current version; a proposal made stale before its approval is refused too', async () => {
    await apply(NEW_FLOW.key, 0, MARKET_ON);
    await expect(
      propose(alice, NEW_FLOW.key, {
        kind: 'change',
        rules: HALF,
        reason: 'stale read',
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', details: { current_version: 1 } });
    // a proposal against version 1, then version 2 appears around the commands (the owner writes an
    // approved rollout and its state directly): the approval refuses the stale proposal
    const stale = await propose(alice, NEW_FLOW.key, {
      kind: 'change',
      expected_version: 1,
      rules: HALF,
      reason: 'later',
    });
    const around = randomUUID();
    await adm().rows(
      "INSERT INTO platform.feature_flag_rollouts (id, flag, kind, base_version, rules, proposed_by, status, decided_by, decided_at, applied_version) VALUES ($1, $2, 'CHANGE', 1, '[]'::jsonb, $3, 'APPROVED', $4, now(), 2) RETURNING id",
      [around, NEW_FLOW.key, ALICE, BOB],
    );
    await adm().rows(
      "INSERT INTO platform.feature_flags (flag, version, rules, rollout_id) VALUES ($1, 2, '[]'::jsonb, $2) RETURNING version",
      [NEW_FLOW.key, around],
    );
    await expect(
      approve(bob, NEW_FLOW.key, stale.data.feature_flag_rollout_id),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', details: { current_version: 2 } });
    expect((await states()).map((row) => row.version)).toEqual([1, 2]);
  });

  test('one open rollout per flag (command and unique index); another flag is independent', async () => {
    await propose(alice, NEW_FLOW.key, {
      kind: 'change',
      rules: MARKET_ON,
      reason: 'first',
    });
    await expect(
      propose(bob, NEW_FLOW.key, {
        kind: 'change',
        rules: HALF,
        reason: 'second',
      }),
    ).rejects.toMatchObject({ code: 'FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED' });
    expect(
      await sqlRefusal(
        "INSERT INTO platform.feature_flag_rollouts (flag, kind, base_version, rules, proposed_by) VALUES ($1, 'CHANGE', 0, '[]'::jsonb, $2)",
        [NEW_FLOW.key, BOB],
      ),
    ).toBe('feature_flag_rollouts_open_key');
    await expect(
      propose(bob, OTHER.key, {
        kind: 'change',
        rules: HALF,
        reason: 'independent',
      }),
    ).resolves.toMatchObject({ outcome: 'created' });
  });

  test('rollback restores the previous state as a new version; with no earlier version it is refused', async () => {
    await apply(NEW_FLOW.key, 0, MARKET_ON);
    await expect(
      propose(alice, NEW_FLOW.key, { kind: 'rollback', expected_version: 1, reason: 'undo' }),
    ).rejects.toMatchObject({ code: 'FEATURE_FLAG_TRANSITION_NOT_ALLOWED' });
    await apply(NEW_FLOW.key, 1, HALF);
    const proposed = await propose(alice, NEW_FLOW.key, {
      kind: 'rollback',
      expected_version: 2,
      reason: 'half rollout misbehaves',
    });
    expect(proposed.data).toMatchObject({
      kind: 'rollback',
      expected_version: 2,
      restores_version: 1,
      rules: MARKET_ON,
    });
    await approve(bob, NEW_FLOW.key, proposed.data.feature_flag_rollout_id);
    expect(await states()).toEqual([
      { flag: NEW_FLOW.key, version: 1, rules: MARKET_ON },
      { flag: NEW_FLOW.key, version: 2, rules: HALF },
      { flag: NEW_FLOW.key, version: 3, rules: MARKET_ON },
    ]);
    // a rollback names its restored version; the CHECK refuses one that does not
    expect(
      await sqlRefusal(
        "INSERT INTO platform.feature_flag_rollouts (flag, kind, base_version, rules, restores_version, proposed_by) VALUES ($1, 'ROLLBACK', 3, '[]'::jsonb, 1, $2)",
        [OTHER.key, ALICE],
      ),
    ).toBe('feature_flag_rollouts_restores_check');
  });

  test('only declared flags: an undeclared key is refused and never read; a malformed key is a bad request', async () => {
    await expect(
      propose(alice, 'NOT_DECLARED_ANYWHERE', {
        kind: 'change',
        rules: [],
        reason: 'x',
      }),
    ).rejects.toMatchObject({ code: 'FEATURE_FLAG_NOT_DECLARED' });
    await expect(
      propose(alice, 'lower_case', {
        kind: 'change',
        rules: [],
        reason: 'x',
      }),
    ).rejects.toMatchObject({
      code: 'FEATURE_FLAG_REQUEST_INVALID',
      details: { fields: ['flag_key'] },
    });
    // a state stored for a key no package declares (written around the commands) is never answered
    const stray = randomUUID();
    await adm().rows(
      "INSERT INTO platform.feature_flag_rollouts (id, flag, kind, base_version, rules, proposed_by, status, decided_by, decided_at, applied_version) VALUES ($1, 'STRAY_FLAG', 'CHANGE', 0, '[{\"target\": {}, \"enabled\": true}]'::jsonb, $2, 'APPROVED', $3, now(), 1) RETURNING id",
      [stray, ALICE, BOB],
    );
    await adm().rows(
      'INSERT INTO platform.feature_flags (flag, version, rules, rollout_id) VALUES (\'STRAY_FLAG\', 1, \'[{"target": {}, "enabled": true}]\'::jsonb, $1) RETURNING version',
      [stray],
    );
    const source = createPostgresFlagSource({ database: db(), catalog, cacheTtlMs: 0 });
    expect(await source.flagState('STRAY_FLAG', new Date())).toBeUndefined();
    const list = await createFlagReads({ database: db(), catalog }).listFeatureFlags();
    expect(list.feature_flags.map((flag) => flag.flag_key)).toEqual([NEW_FLOW.key, OTHER.key]);
  });

  test('targeting: only environment, market, trade and cohort with an optional percentage (code and CHECK)', async () => {
    for (const rules of [
      [{ target: { community: 'oak-park' }, enabled: true }],
      [{ target: { market: 'houston' }, enabled: true, percentage: 101 }],
      [{ target: { market: 'houston' }, enabled: false, percentage: 10 }],
      [{ target: { market: 'houston' }, enabled: true, default: true }],
      [{ target: { market: '' }, enabled: true }],
      'all',
    ]) {
      await expect(
        propose(alice, NEW_FLOW.key, {
          kind: 'change',
          rules,
          reason: 'x',
        }),
      ).rejects.toMatchObject({
        code: 'FEATURE_FLAG_REQUEST_INVALID',
        details: { fields: ['rules'] },
      });
    }
    for (const rules of [
      '[{"target": {"community": "oak-park"}, "enabled": true}]',
      '[{"target": {"market": "houston"}, "enabled": true, "percentage": 101}]',
      '[{"target": {"market": "houston"}, "enabled": true, "percentage": 10.5}]',
      '[{"target": {"market": "houston"}, "enabled": false, "percentage": 10}]',
      '[{"target": {"market": "houston"}, "enabled": true, "default": true}]',
      '{"target": {}}',
    ]) {
      expect(
        await sqlRefusal(
          "INSERT INTO platform.feature_flag_rollouts (flag, kind, base_version, rules, proposed_by) VALUES ($1, 'CHANGE', 0, $2::jsonb, $3)",
          [NEW_FLOW.key, rules, ALICE],
        ),
        rules,
      ).toBe('feature_flag_rollouts_rules_check');
    }
    // every dimension at once is accepted
    await expect(
      propose(alice, NEW_FLOW.key, {
        kind: 'change',
        rules: [
          {
            target: { environment: 'staging', market: 'houston', trade: 'hvac', cohort: 'pilot' },
            enabled: true,
            percentage: 25,
          },
          { target: {}, enabled: false },
        ],
        reason: 'all five',
      }),
    ).resolves.toMatchObject({ outcome: 'created' });
  });

  test('a reason is required on every step, and nothing is written without one', async () => {
    await expect(
      propose(alice, NEW_FLOW.key, { kind: 'change', rules: [], reason: ' ' }),
    ).rejects.toMatchObject({ code: 'FEATURE_FLAG_REASON_REQUIRED' });
    const proposed = await propose(alice, NEW_FLOW.key, {
      kind: 'change',
      rules: [],
      reason: 'ok',
    });
    await expect(
      inRequest(() =>
        db().transaction((tx) =>
          commands.approveFlagRollout(tx, {
            actor: bob,
            flagKey: NEW_FLOW.key,
            rolloutId: proposed.data.feature_flag_rollout_id,
            body: {},
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: 'FEATURE_FLAG_REASON_REQUIRED' });
    expect(await states()).toEqual([]);
    expect((await audits()).map((row) => row.action)).toEqual([FLAG_AUDIT_ACTIONS.propose]);
  });

  test('decline: the proposer may withdraw; a decided rollout is decided once (command and guard)', async () => {
    const proposed = await propose(alice, NEW_FLOW.key, {
      kind: 'change',
      rules: MARKET_ON,
      reason: 'x',
    });
    const id = proposed.data.feature_flag_rollout_id;
    await expect(decline(alice, NEW_FLOW.key, id)).resolves.toMatchObject({
      data: { status: 'DECLINED', decided_by: ALICE, applied_version: null },
    });
    // the decline's own audit row: the decider, the reason, PROPOSED before and DECLINED after
    const rows = await audits();
    expect(rows.map((row) => row.action)).toEqual([
      FLAG_AUDIT_ACTIONS.propose,
      FLAG_AUDIT_ACTIONS.decline,
    ]);
    expect(rows[1]).toMatchObject({
      actor_id: ALICE,
      reason: 'not now',
      resource_type: 'feature_flag_rollout',
      before_summary: { status: 'PROPOSED' },
      after_summary: {
        flag: NEW_FLOW.key,
        kind: 'CHANGE',
        status: 'DECLINED',
        applied_version: null,
        rule_count: 1,
        rules_sha256: rulesDigest(MARKET_ON),
      },
    });
    expect(await states()).toEqual([]);
    await expect(approve(bob, NEW_FLOW.key, id)).rejects.toMatchObject({
      code: 'FEATURE_FLAG_TRANSITION_NOT_ALLOWED',
    });
    await expect(approve(bob, OTHER.key, id)).rejects.toMatchObject({
      code: 'FEATURE_FLAG_ROLLOUT_NOT_FOUND',
    });
    expect(
      await sqlRefusal(
        "UPDATE platform.feature_flag_rollouts SET status = 'PROPOSED', decided_by = NULL, decided_at = NULL, version = version + 1 WHERE id = $1",
        [id],
      ),
    ).toBe('feature_flag_rollouts_decided_once');
    expect(await sqlRefusal('DELETE FROM platform.feature_flag_rollouts WHERE id = $1', [id])).toBe(
      'feature_flag_rollouts_no_delete',
    );
    expect(
      await sqlRefusal(
        "UPDATE platform.feature_flag_rollouts SET rules = '[]'::jsonb WHERE id = $1",
        [id],
      ),
    ).toBe('feature_flag_rollouts_identity_fixed');
  });

  test('eligibility at approval: a proposer who may no longer propose, or an approver whose grant ended, is refused and nothing is applied (D-16)', async () => {
    const proposed = await propose(alice, NEW_FLOW.key, {
      kind: 'change',
      rules: MARKET_ON,
      reason: 'try',
    });
    const id = proposed.data.feature_flag_rollout_id;
    // the approver's grant is checked (and locked) first, then the proposer's
    noLongerProposer.add(ALICE);
    await expect(approve(bob, NEW_FLOW.key, id)).rejects.toMatchObject({
      code: 'FEATURE_FLAG_PROPOSER_INELIGIBLE',
    });
    expect(grantCalls).toEqual([`decide:${BOB}`, `propose:${ALICE}`]);
    noLongerProposer.clear();
    noLongerDecider.add(BOB);
    await expect(approve(bob, NEW_FLOW.key, id)).rejects.toMatchObject({
      code: 'FEATURE_FLAG_APPROVER_INELIGIBLE',
    });
    expect(await states()).toEqual([]);
    expect((await audits()).map((row) => row.action)).toEqual([FLAG_AUDIT_ACTIONS.propose]);
    // the rollout stayed PROPOSED: once both are eligible again it can be approved
    noLongerDecider.clear();
    await expect(approve(bob, NEW_FLOW.key, id)).resolves.toMatchObject({
      data: { status: 'APPROVED', applied_version: 1 },
    });
  });

  test('versions are append-only with no gap', async () => {
    await apply(NEW_FLOW.key, 0, MARKET_ON);
    expect(
      await sqlRefusal("UPDATE platform.feature_flags SET rules = '[]'::jsonb WHERE flag = $1", [
        NEW_FLOW.key,
      ]),
    ).toBe('feature_flags_append_only');
    expect(
      await sqlRefusal('DELETE FROM platform.feature_flags WHERE flag = $1', [NEW_FLOW.key]),
    ).toBe('feature_flags_append_only');
    // an approved rollout claiming version 3 of a flag at version 1
    const gap = randomUUID();
    await adm().rows(
      "INSERT INTO platform.feature_flag_rollouts (id, flag, kind, base_version, rules, proposed_by, status, decided_by, decided_at, applied_version) VALUES ($1, $2, 'CHANGE', 2, '[]'::jsonb, $3, 'APPROVED', $4, now(), 3) RETURNING id",
      [gap, NEW_FLOW.key, ALICE, BOB],
    );
    expect(
      await sqlRefusal(
        "INSERT INTO platform.feature_flags (flag, version, rules, rollout_id) VALUES ($1, 3, '[]'::jsonb, $2)",
        [NEW_FLOW.key, gap],
      ),
    ).toBe('feature_flags_version_sequence');
  });

  test('the staff list: every declared flag with its version, rules and open rollout', async () => {
    await apply(NEW_FLOW.key, 0, MARKET_ON);
    await propose(alice, OTHER.key, {
      kind: 'change',
      rules: HALF,
      reason: 'x',
    });
    const list = await createFlagReads({ database: db(), catalog }).listFeatureFlags();
    expect(list.feature_flags).toMatchObject([
      { flag_key: NEW_FLOW.key, version: 1, rules: MARKET_ON, open_rollouts: [] },
      {
        flag_key: OTHER.key,
        version: 0,
        rules: [],
        updated_at: null,
        open_rollouts: [{ status: 'PROPOSED', rules: HALF }],
      },
    ]);
  });

  test('the source caches a read for its time, shares one read, and an unreadable store resolves off (FIX-PLAT-007 D-4)', async () => {
    await apply(NEW_FLOW.key, 0, MARKET_ON);
    let clock = 1_000;
    const source = createPostgresFlagSource({
      database: db(),
      catalog,
      cacheTtlMs: 30_000,
      now: () => clock,
    });
    expect((await source.flagState(NEW_FLOW.key, new Date()))?.version).toBe('1');
    await apply(NEW_FLOW.key, 1, HALF);
    // within the cache time the process still answers version 1; after it, version 2
    expect((await source.flagState(NEW_FLOW.key, new Date()))?.version).toBe('1');
    clock += 30_000;
    const [first, second] = await Promise.all([
      source.flagState(NEW_FLOW.key, new Date()),
      source.flagState(NEW_FLOW.key, new Date()),
    ]);
    expect(first?.version).toBe('2');
    expect(second).toBe(first);

    const unreachable = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue('postgres://fixora@127.0.0.1:1/none') },
      logger: logger(),
    });
    try {
      const broken = createPostgresFlagSource({ database: unreachable, catalog });
      await expect(broken.flagState(NEW_FLOW.key, new Date())).rejects.toBeDefined();
      const off = await resolveFlag(
        { flag: NEW_FLOW, context: { environment: 'staging', market: 'houston' } },
        { source: broken },
      );
      expect(off).toMatchObject({ enabled: false, reason: 'source-unavailable' });
    } finally {
      await unreachable.close();
    }
  });

  test('G-COM-005-62: a read that waits for a lock too long is off and is not kept; the next one says what is set', async () => {
    const proposed = await propose(alice, NEW_FLOW.key, {
      kind: 'change',
      rules: MARKET_ON,
      reason: 'pilot market first',
    });
    await approve(bob, NEW_FLOW.key, proposed.data.feature_flag_rollout_id);
    const deciding = createDatabase({
      lockWaitMs: 200,
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: logger(),
    });
    try {
      // the same source, which keeps what it read for 30 seconds
      const source = createPostgresFlagSource({ database: deciding, catalog });
      const ask = () =>
        resolveFlag(
          { flag: NEW_FLOW, context: { environment: 'staging', market: 'houston' } },
          { source },
        );
      await db().transaction(async (tx) => {
        await tx.query('LOCK TABLE platform.feature_flags IN ACCESS EXCLUSIVE MODE');
        expect(await ask()).toMatchObject({ enabled: false, reason: 'source-unavailable' });
      });
      expect(await ask()).toMatchObject({ enabled: true, reason: 'rule-on' });
    } finally {
      await deciding.close();
    }
  });
});
