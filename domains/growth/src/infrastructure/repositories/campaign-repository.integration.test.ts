import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { testChange } from '../../domain/state-machines/minted.test-support.js';
import { campaignRepository as repo } from './campaign-repository.js';
import { campaignRunRepository } from './campaign-run-repository.js';
import {
  appRejection,
  at,
  createAudience,
  createCampaign,
  createRunContext,
  createVersionedCampaign,
  deferred,
  newId,
  refusal,
  useTestDatabase,
} from './growth.test-support.js';

/**
 * AC-2 and AC-3 of FIX-GROW-001: the Campaign aggregate against a real PostgreSQL (decisions D-1,
 * D-5 to D-9, D-26; invariant 4). Every child write is taken under the campaign version, and a
 * version a run references cannot change, through the repository or around it.
 */
describe('FIX-GROW-001: the campaign repository', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const versionOf = async (id: string) => (await inTx((tx) => repo.loadCampaign(tx, id)))?.version;

  test('a campaign starts in DRAFT at version 1 and is saved by compare-and-set', async () => {
    const campaign = await inTx((tx) => createCampaign(tx));
    expect(campaign).toMatchObject({
      state: 'DRAFT',
      version: 1,
      campaignType: 'SEASONAL_MAINTENANCE_REMINDER',
    });
    const saved = await inTx((tx) =>
      repo.saveCampaignState(
        tx,
        testChange({ id: campaign.id, expectedState: 'DRAFT', state: 'VALIDATED', version: 1 }),
      ),
    );
    expect(saved).toMatchObject({ state: 'VALIDATED', version: 2 });
    const stale = await appRejection(
      inTx((tx) =>
        repo.saveCampaignState(
          tx,
          testChange({
            id: campaign.id,
            expectedState: 'VALIDATED',
            state: 'SCHEDULED',
            version: 1,
          }),
        ),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect((await inTx((tx) => repo.loadCampaign(tx, campaign.id)))?.state).toBe('VALIDATED');
    const missing = await appRejection(
      inTx((tx) =>
        repo.saveCampaignState(
          tx,
          testChange({ id: newId(), expectedState: 'VALIDATED', state: 'SCHEDULED', version: 1 }),
        ),
      ),
    );
    expect(missing.code).toBe('GROWTH_CAMPAIGN_NOT_FOUND');
  });

  test('only the seasonal maintenance reminder exists (OD-W9-04); an unknown state, a changed type and a deletion are refused by the schema', async () => {
    const other = await refusal(
      inTx((tx) =>
        tx.query(
          "INSERT INTO growth.campaigns (campaign_type, display_name) VALUES ('CAPACITY_OPPORTUNITY', 'x')",
        ),
      ),
    );
    expect(other.constraint).toBe('campaigns_campaign_type_check');
    const campaign = await inTx((tx) => createCampaign(tx));
    for (const [sql, constraint] of [
      ["UPDATE growth.campaigns SET state = 'ARCHIVED' WHERE id = $1", 'campaigns_state_check'],
      [
        "UPDATE growth.campaigns SET campaign_type = 'POST_JOB' WHERE id = $1",
        'campaigns_identity_fixed',
      ],
      [
        "UPDATE growth.campaigns SET created_at = now() - interval '1 day' WHERE id = $1",
        'campaigns_identity_fixed',
      ],
      ['UPDATE growth.campaigns SET version = 0 WHERE id = $1', 'campaigns_version_check'],
      ['DELETE FROM growth.campaigns WHERE id = $1', 'campaigns_no_delete'],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [campaign.id])))).constraint, sql).toBe(
        constraint,
      );
    }
    await expect(
      inTx((tx) =>
        repo.createCampaign(tx, { campaignType: 'POST_JOB' as never, displayName: 'x' }),
      ),
    ).rejects.toThrow(/^createCampaign: campaignType must be a campaign type$/);
  });

  test('versions are numbered under the campaign version; a stale child write writes nothing', async () => {
    const campaign = await inTx((tx) => createCampaign(tx));
    const first = await inTx((tx) =>
      repo.createVersion(tx, campaign.id, 1, { audienceDefinitionId: null }),
    );
    expect(first.value.versionNumber).toBe(1);
    expect(first.campaignVersion).toBe(2);
    const second = await inTx((tx) =>
      repo.createVersion(tx, campaign.id, 2, { audienceDefinitionId: null }),
    );
    expect(second.value.versionNumber).toBe(2);
    const stale = await appRejection(
      inTx((tx) => repo.createVersion(tx, campaign.id, 2, { audienceDefinitionId: null })),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    const staleRule = await appRejection(
      inTx((tx) => repo.addEligibilityRule(tx, campaign.id, 1, first.value.id, { ruleCode: 'X' })),
    );
    expect(staleRule.code).toBe('VERSION_CONFLICT');
    expect(
      (await inTx((tx) => repo.listVersions(tx, campaign.id))).map((v) => v.versionNumber),
    ).toEqual([1, 2]);
    expect(await versionOf(campaign.id)).toBe(3);
    const duplicate = await refusal(
      inTx((tx) =>
        tx.query(
          'INSERT INTO growth.campaign_versions (campaign_id, version_number) VALUES ($1, 1)',
          [campaign.id],
        ),
      ),
    );
    expect(duplicate).toEqual({
      code: 'DATABASE_CONSTRAINT_VIOLATION',
      constraint: 'campaign_versions_number_key',
    });
  });

  test('a draft version takes its audience, one trigger and its rules, each bumping the campaign version', async () => {
    const { campaign, version } = await inTx((tx) => createVersionedCampaign(tx));
    const audience = await inTx((tx) => createAudience(tx));
    const moved = await inTx((tx) =>
      repo.setVersionAudience(tx, campaign.id, campaign.version, version.id, audience.id),
    );
    expect(moved.value.audienceDefinitionId).toBe(audience.id);
    const trigger = await inTx((tx) =>
      repo.addVersionTrigger(tx, campaign.id, moved.campaignVersion, version.id, {
        triggerType: 'STAFF_SCHEDULED',
      }),
    );
    const eligibility = await inTx((tx) =>
      repo.addEligibilityRule(tx, campaign.id, trigger.campaignVersion, version.id, {
        ruleCode: 'OPEN_SERVICE_REGION',
      }),
    );
    const suppression = await inTx((tx) =>
      repo.addSuppressionRule(tx, campaign.id, eligibility.campaignVersion, version.id, {
        ruleCode: 'MARKETING_CONSENT_MISSING',
      }),
    );
    expect(suppression.campaignVersion).toBe(campaign.version + 4);
    const contents = await inTx((tx) => repo.loadVersionContents(tx, version.id));
    expect(contents?.trigger?.triggerType).toBe('STAFF_SCHEDULED');
    expect(contents?.eligibilityRules.map((r) => r.ruleCode)).toEqual(['OPEN_SERVICE_REGION']);
    expect(contents?.suppressionRules.map((r) => r.ruleCode)).toEqual([
      'MARKETING_CONSENT_MISSING',
    ]);
    // one trigger per version; one rule per code
    const second = await appRejection(
      inTx((tx) =>
        repo.addVersionTrigger(tx, campaign.id, suppression.campaignVersion, version.id, {
          triggerType: 'STAFF_SCHEDULED',
        }),
      ),
    );
    expect(second.code).toBe('GROWTH_WRITE_CONFLICT');
    const again = await appRejection(
      inTx((tx) =>
        repo.addEligibilityRule(tx, campaign.id, suppression.campaignVersion, version.id, {
          ruleCode: 'OPEN_SERVICE_REGION',
        }),
      ),
    );
    expect(again.code).toBe('GROWTH_WRITE_CONFLICT');
    // only staff scheduling exists as a trigger (OD-W9-04 (i)); rules and triggers are append only
    const eventTrigger = await refusal(
      inTx(async (tx) => {
        const v = await repo.createVersion(tx, campaign.id, suppression.campaignVersion, {
          audienceDefinitionId: null,
        });
        await tx.query(
          "INSERT INTO growth.campaign_triggers (campaign_version_id, trigger_type) VALUES ($1, 'MAINTENANCE_DUE')",
          [v.value.id],
        );
      }),
    );
    expect(eventTrigger.constraint).toBe('campaign_triggers_trigger_type_check');
    for (const [sql, constraint] of [
      [
        "UPDATE growth.eligibility_rules SET rule_code = 'Y' WHERE id = $1",
        'eligibility_rules_append_only',
      ],
      ['DELETE FROM growth.eligibility_rules WHERE id = $1', 'eligibility_rules_append_only'],
    ] as const) {
      expect(
        (await refusal(inTx((tx) => tx.query(sql, [eligibility.value.id])))).constraint,
        sql,
      ).toBe(constraint);
    }
  });

  test('a child write naming a version of another campaign is not found and touches no version', async () => {
    const mine = await inTx((tx) => createVersionedCampaign(tx));
    const theirs = await inTx((tx) => createVersionedCampaign(tx));
    const refused = await appRejection(
      inTx((tx) =>
        repo.addSuppressionRule(tx, mine.campaign.id, mine.campaign.version, theirs.version.id, {
          ruleCode: 'X',
        }),
      ),
    );
    expect(refused.code).toBe('GROWTH_CAMPAIGN_VERSION_NOT_FOUND');
    expect(await versionOf(mine.campaign.id)).toBe(mine.campaign.version);
  });

  test('two child writes racing at one campaign version: exactly one wins', async () => {
    const { campaign, version } = await inTx((tx) => createVersionedCampaign(tx));
    const results = await Promise.allSettled([
      db().transaction((tx) =>
        repo.addEligibilityRule(tx, campaign.id, campaign.version, version.id, { ruleCode: 'A' }),
      ),
      db().transaction((tx) =>
        repo.addSuppressionRule(tx, campaign.id, campaign.version, version.id, { ruleCode: 'B' }),
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await versionOf(campaign.id)).toBe(campaign.version + 1);
  });

  test('AC-3 (repository): once a run references a version, its audience, trigger and rules cannot change', async () => {
    const { campaign, version } = await inTx((tx) => createRunContext(tx));
    const audience = await inTx((tx) => createAudience(tx));
    const attempts: readonly (() => Promise<unknown>)[] = [
      () =>
        inTx((tx) =>
          repo.setVersionAudience(tx, campaign.id, campaign.version, version.id, audience.id),
        ),
      () =>
        inTx((tx) => repo.setVersionAudience(tx, campaign.id, campaign.version, version.id, null)),
      () =>
        inTx((tx) =>
          repo.addVersionTrigger(tx, campaign.id, campaign.version, version.id, {
            triggerType: 'STAFF_SCHEDULED',
          }),
        ),
      () =>
        inTx((tx) =>
          repo.addEligibilityRule(tx, campaign.id, campaign.version, version.id, {
            ruleCode: 'NEW',
          }),
        ),
      () =>
        inTx((tx) =>
          repo.addSuppressionRule(tx, campaign.id, campaign.version, version.id, {
            ruleCode: 'NEW',
          }),
        ),
    ];
    for (const attempt of attempts) {
      expect((await appRejection(attempt())).code).toBe('GROWTH_CAMPAIGN_VERSION_IMMUTABLE');
    }
    // nothing was written: the campaign version did not move and the version is as it was
    expect(await versionOf(campaign.id)).toBe(campaign.version);
    const contents = await inTx((tx) => repo.loadVersionContents(tx, version.id));
    expect(contents?.version.audienceDefinitionId).toBe(version.audienceDefinitionId);
    expect(contents?.trigger).toBeNull();
    expect(contents?.eligibilityRules).toEqual([]);
    expect(contents?.suppressionRules).toEqual([]);
    // a new version of the same campaign stays editable
    const next = await inTx((tx) =>
      repo.createVersion(tx, campaign.id, campaign.version, { audienceDefinitionId: null }),
    );
    expect(next.value.versionNumber).toBe(2);
  });

  test('AC-3 (schema): a raw UPDATE of a referenced version and a raw child INSERT are refused by name', async () => {
    const { version } = await inTx((tx) => createRunContext(tx));
    for (const [sql, constraint] of [
      [
        'UPDATE growth.campaign_versions SET audience_definition_id = NULL WHERE id = $1',
        'campaign_versions_run_started',
      ],
      [
        'UPDATE growth.campaign_versions SET updated_at = now() WHERE id = $1',
        'campaign_versions_run_started',
      ],
      [
        "INSERT INTO growth.campaign_triggers (campaign_version_id, trigger_type) VALUES ($1, 'STAFF_SCHEDULED')",
        'campaign_triggers_run_started',
      ],
      [
        "INSERT INTO growth.eligibility_rules (campaign_version_id, rule_code) VALUES ($1, 'RAW')",
        'eligibility_rules_run_started',
      ],
      [
        "INSERT INTO growth.suppression_rules (campaign_version_id, rule_code) VALUES ($1, 'RAW')",
        'suppression_rules_run_started',
      ],
      ['DELETE FROM growth.campaign_versions WHERE id = $1', 'campaign_versions_no_delete'],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [version.id])))).constraint, sql).toBe(
        constraint,
      );
    }
  });

  test('a run must use a version of its own campaign', async () => {
    const mine = await inTx((tx) => createVersionedCampaign(tx));
    const theirs = await inTx((tx) => createVersionedCampaign(tx));
    const raw = await refusal(
      inTx((tx) =>
        tx.query(
          'INSERT INTO growth.campaign_runs (campaign_id, campaign_version_id, scheduled_for) VALUES ($1, $2, now())',
          [mine.campaign.id, theirs.version.id],
        ),
      ),
    );
    expect(raw.constraint).toBe('campaign_runs_version_fkey');
    const viaRepo = await appRejection(
      inTx((tx) =>
        campaignRunRepository.createRun(tx, mine.campaign.id, mine.campaign.version, {
          campaignVersionId: theirs.version.id,
          scheduledFor: at,
        }),
      ),
    );
    expect(viaRepo.code).toBe('GROWTH_CAMPAIGN_VERSION_NOT_FOUND');
  });

  test('review m-1: the invariant-4 guards refuse a write made at any level but READ COMMITTED', async () => {
    const { campaign, version, audience } = await inTx((tx) => createVersionedCampaign(tx));
    const writes: readonly (readonly [string, string, readonly string[]])[] = [
      [
        'INSERT INTO growth.campaign_runs (campaign_id, campaign_version_id, scheduled_for) VALUES ($1, $2, now())',
        'campaign_runs_read_committed',
        [campaign.id, version.id],
      ],
      [
        'UPDATE growth.campaign_versions SET audience_definition_id = NULL WHERE id = $1',
        'campaign_versions_read_committed',
        [version.id],
      ],
      [
        'INSERT INTO growth.campaign_versions (campaign_id, version_number) VALUES ($1, 99)',
        'campaign_versions_read_committed',
        [campaign.id],
      ],
      [
        "INSERT INTO growth.eligibility_rules (campaign_version_id, rule_code) VALUES ($1, 'LATE')",
        'eligibility_rules_read_committed',
        [version.id],
      ],
      [
        "INSERT INTO growth.suppression_rules (campaign_version_id, rule_code) VALUES ($1, 'LATE')",
        'suppression_rules_read_committed',
        [version.id],
      ],
      [
        "INSERT INTO growth.campaign_triggers (campaign_version_id, trigger_type) VALUES ($1, 'STAFF_SCHEDULED')",
        'campaign_triggers_read_committed',
        [version.id],
      ],
      [
        "INSERT INTO growth.segments (audience_definition_id, attribute) VALUES ($1, 'MARKETING_CONSENT')",
        'segments_read_committed',
        [audience.id],
      ],
    ];
    for (const level of ['REPEATABLE READ', 'SERIALIZABLE']) {
      for (const [sql, constraint, params] of writes) {
        const refused = await refusal(
          db().transaction(async (tx) => {
            await tx.query(`SET TRANSACTION ISOLATION LEVEL ${level}`);
            await tx.query(sql, [...params]);
          }),
        );
        expect(refused.constraint, `${level}: ${sql}`).toBe(constraint);
      }
    }
    // through the repository too, and nothing was written
    const viaRepository = await refusal(
      db().transaction(async (tx) => {
        await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await campaignRunRepository.createRun(tx, campaign.id, campaign.version, {
          campaignVersionId: version.id,
          scheduledFor: at,
        });
      }),
    );
    expect(viaRepository).toEqual({
      code: 'GROWTH_WRITE_REJECTED',
      constraint: 'campaign_runs_read_committed',
    });
    expect(await inTx((tx) => campaignRunRepository.listRuns(tx, campaign.id))).toEqual([]);
    expect(await versionOf(campaign.id)).toBe(campaign.version);
  });

  test('D-26: a version edit or a rule insert racing a run start waits for the run and is then refused', async () => {
    const waiting = async (): Promise<number> =>
      Number(
        (
          await inTx((tx) =>
            tx.query<{ waiting: string } & Record<string, never>>(
              `SELECT count(*)::text AS waiting FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
               WHERE NOT l.granted AND a.datname = current_database()`,
            ),
          )
        ).rows[0]?.waiting ?? '0',
      );
    for (const [sql, constraint] of [
      [
        'UPDATE growth.campaign_versions SET audience_definition_id = NULL WHERE id = $1',
        'campaign_versions_run_started',
      ],
      [
        "INSERT INTO growth.eligibility_rules (campaign_version_id, rule_code) VALUES ($1, 'LATE')",
        'eligibility_rules_run_started',
      ],
    ] as const) {
      const { campaign, version } = await inTx((tx) => createVersionedCampaign(tx));
      const inserted = deferred();
      const release = deferred();
      // A: the run start, written around the repository and held open
      const runStart = db().transaction(async (tx) => {
        await tx.query(
          'INSERT INTO growth.campaign_runs (campaign_id, campaign_version_id, scheduled_for) VALUES ($1, $2, now())',
          [campaign.id, version.id],
        );
        inserted.resolve();
        await release.promise;
      });
      await inserted.promise;
      // B: the edit, started while A is open; it must wait on A's lock
      const edit = refusal(db().transaction((tx) => tx.query(sql, [version.id])));
      for (let i = 0; i < 100 && (await waiting()) === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(await waiting(), sql).toBeGreaterThan(0);
      release.resolve();
      await runStart;
      expect((await edit).constraint, sql).toBe(constraint);
    }
  });
});
