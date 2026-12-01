import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { audienceRepository } from './audience-repository.js';
import { campaignRepository } from './campaign-repository.js';
import {
  REGION_ID,
  constraintOf,
  newId,
  rejection,
  useTestDatabase,
} from './growth.test-support.js';

/**
 * FIX-GROW-002 review M-1 and m-1 against a real PostgreSQL: the database guards of the
 * `_growth-campaign-approval.sql` expand migration (plan D-4 to D-6) hold for a writer that bypasses
 * the commands. Each case builds its fixture and makes the refused write in one transaction, which
 * the refusal rolls back, and asserts the constraint PostgreSQL names. Two CHECKs sit behind the
 * approval trigger (which refuses the same writes first, by name); their cases disable that trigger
 * inside the refused transaction, so the disable rolls back with it.
 */
type Part = 'campaign' | 'version' | 'audience' | 'segment';

interface Fixture {
  readonly campaignId: string;
  readonly versionId: string;
  readonly audienceId: string | null;
  readonly drafters: Readonly<Record<Part, string | null>>;
}

async function fixture(
  tx: Transaction,
  options: { readonly unknown?: Part; readonly noAudience?: boolean } = {},
): Promise<Fixture> {
  const drafter = (part: Part) => (options.unknown === part ? null : newId());
  const drafters = {
    campaign: drafter('campaign'),
    version: drafter('version'),
    audience: drafter('audience'),
    segment: drafter('segment'),
  };
  const by = (id: string | null) => (id === null ? {} : { createdByUserId: id });
  const campaign = await campaignRepository.createCampaign(tx, {
    campaignType: 'SEASONAL_MAINTENANCE_REMINDER',
    displayName: 'Autumn furnace check',
    ...by(drafters.campaign),
  });
  let audienceId: string | null = null;
  if (options.noAudience !== true) {
    const audience = await audienceRepository.createAudienceDefinition(tx, {
      displayName: 'Open region homeowners',
      ...by(drafters.audience),
    });
    await audienceRepository.addSegment(tx, audience.id, {
      attribute: 'OPEN_SERVICE_REGION',
      attributeValue: REGION_ID,
      ...by(drafters.segment),
    });
    audienceId = audience.id;
  }
  const { value: version } = await campaignRepository.createVersion(
    tx,
    campaign.id,
    campaign.version,
    { audienceDefinitionId: audienceId, ...by(drafters.version) },
  );
  return { campaignId: campaign.id, versionId: version.id, audienceId, drafters };
}

const validate = (tx: Transaction, f: Fixture, validator: string, versionId = f.versionId) =>
  tx.query(
    `UPDATE growth.campaigns SET validated_version_id = $2, validated_by_user_id = $3,
       validated_at = now() WHERE id = $1`,
    [f.campaignId, versionId, validator],
  );
const approve = (tx: Transaction, f: Fixture, approver: string, versionId = f.versionId) =>
  tx.query(
    `UPDATE growth.campaigns SET approved_version_id = $2, approved_by_user_id = $3,
       approved_at = now() WHERE id = $1`,
    [f.campaignId, versionId, approver],
  );

describe('FIX-GROW-002 review M-1: the approval guards of the expand migration', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const refusedBy = async (work: (tx: Transaction) => Promise<unknown>) =>
    constraintOf(await rejection(inTx(work)));
  const count = async (sql: string, params: unknown[]) =>
    inTx(async (tx) => (await tx.query(sql, params as never[])).rows.length);

  test('control: a second person approves the validated version of a fully drafted campaign', async () => {
    const approved = await inTx(async (tx) => {
      const f = await fixture(tx);
      await validate(tx, f, newId());
      await approve(tx, f, newId());
      return f.campaignId;
    });
    expect(
      await count(
        'SELECT 1 FROM growth.campaigns WHERE id = $1 AND approved_by_user_id IS NOT NULL',
        [approved],
      ),
    ).toBe(1);
  });

  for (const part of ['campaign', 'version', 'audience', 'segment'] as const) {
    test(`OD-W9-06: the ${part} drafter cannot approve (campaigns_approver_is_drafter)`, async () => {
      expect(
        await refusedBy(async (tx) => {
          const f = await fixture(tx);
          await validate(tx, f, newId());
          await approve(tx, f, f.drafters[part] ?? '');
        }),
      ).toBe('campaigns_approver_is_drafter');
    });
  }

  test('OD-W9-06: the validator (the proposer) cannot approve (campaigns_approver_is_drafter)', async () => {
    const validator = newId();
    expect(
      await refusedBy(async (tx) => {
        const f = await fixture(tx);
        await validate(tx, f, validator);
        await approve(tx, f, validator);
      }),
    ).toBe('campaigns_approver_is_drafter');
  });

  for (const part of ['campaign', 'version', 'audience', 'segment'] as const) {
    test(`an unknown ${part} drafter refuses the approval (campaigns_drafter_unknown)`, async () => {
      expect(
        await refusedBy(async (tx) => {
          const f = await fixture(tx, { unknown: part });
          await validate(tx, f, newId());
          await approve(tx, f, newId());
        }),
      ).toBe('campaigns_drafter_unknown');
    });
  }

  test('review m-1: a version with no audience refuses the approval (campaigns_drafter_unknown)', async () => {
    expect(
      await refusedBy(async (tx) => {
        const f = await fixture(tx, { noAudience: true });
        await validate(tx, f, newId());
        await approve(tx, f, newId());
      }),
    ).toBe('campaigns_drafter_unknown');
  });

  test('a version of another campaign cannot be the validated one (campaigns_decision_version)', async () => {
    expect(
      await refusedBy(async (tx) => {
        const f = await fixture(tx);
        const other = await fixture(tx);
        await validate(tx, f, newId(), other.versionId);
      }),
    ).toBe('campaigns_decision_version');
  });

  test('a campaign is created undecided: a decision at insert is refused (campaigns_decision_version)', async () => {
    expect(
      await refusedBy(async (tx) => {
        const f = await fixture(tx);
        await tx.query(
          `INSERT INTO growth.campaigns
             (id, campaign_type, display_name, created_by_user_id,
              validated_version_id, validated_by_user_id, validated_at)
           VALUES ($1, 'SEASONAL_MAINTENANCE_REMINDER', 'Copy', $2, $3, $2, now())`,
          [newId(), newId(), f.versionId],
        );
      }),
    ).toBe('campaigns_decision_version');
  });

  test('a validation is written once (campaigns_decision_fixed)', async () => {
    expect(
      await refusedBy(async (tx) => {
        const f = await fixture(tx);
        await validate(tx, f, newId());
        await tx.query('UPDATE growth.campaigns SET validated_by_user_id = $2 WHERE id = $1', [
          f.campaignId,
          newId(),
        ]);
      }),
    ).toBe('campaigns_decision_fixed');
  });

  test('an approval is written once (campaigns_decision_fixed)', async () => {
    expect(
      await refusedBy(async (tx) => {
        const f = await fixture(tx);
        await validate(tx, f, newId());
        await approve(tx, f, newId());
        await tx.query('UPDATE growth.campaigns SET approved_by_user_id = $2 WHERE id = $1', [
          f.campaignId,
          newId(),
        ]);
      }),
    ).toBe('campaigns_decision_fixed');
  });

  test('the campaign drafter is fixed (campaigns_drafter_fixed)', async () => {
    expect(
      await refusedBy(async (tx) => {
        const f = await fixture(tx);
        await tx.query('UPDATE growth.campaigns SET created_by_user_id = $2 WHERE id = $1', [
          f.campaignId,
          newId(),
        ]);
      }),
    ).toBe('campaigns_drafter_fixed');
  });

  test('the version drafter is fixed (campaign_versions_drafter_fixed)', async () => {
    expect(
      await refusedBy(async (tx) => {
        const f = await fixture(tx);
        await tx.query(
          'UPDATE growth.campaign_versions SET created_by_user_id = $2 WHERE id = $1',
          [f.versionId, newId()],
        );
      }),
    ).toBe('campaign_versions_drafter_fixed');
  });

  test('behind the trigger: the approver is not the validator (campaigns_second_person_check)', async () => {
    const validator = newId();
    expect(
      await refusedBy(async (tx) => {
        const f = await fixture(tx);
        await validate(tx, f, validator);
        await tx.query(
          'ALTER TABLE growth.campaigns DISABLE TRIGGER campaigns_approval_guard_update',
        );
        await approve(tx, f, validator);
      }),
    ).toBe('campaigns_second_person_check');
  });

  test('behind the trigger: the approved version is the validated one (campaigns_approved_validated_check)', async () => {
    expect(
      await refusedBy(async (tx) => {
        const f = await fixture(tx);
        await validate(tx, f, newId());
        await tx.query(
          'ALTER TABLE growth.campaigns DISABLE TRIGGER campaigns_approval_guard_update',
        );
        await approve(tx, f, newId(), newId());
      }),
    ).toBe('campaigns_approved_validated_check');
  });

  test('G-GROW-003-3: a validated version row is not updated (campaign_versions_validated)', async () => {
    expect(
      await refusedBy(async (tx) => {
        const f = await fixture(tx);
        await validate(tx, f, newId());
        await tx.query('UPDATE growth.campaign_versions SET updated_at = now() WHERE id = $1', [
          f.versionId,
        ]);
      }),
    ).toBe('campaign_versions_validated');
  });

  for (const [table, column, value] of [
    ['campaign_triggers', 'trigger_type', 'STAFF_SCHEDULED'],
    ['eligibility_rules', 'rule_code', 'PROBE'],
    ['suppression_rules', 'rule_code', 'PROBE'],
  ] as const) {
    test(`G-GROW-003-3: a validated version gains no ${table} row (${table}_validated)`, async () => {
      expect(
        await refusedBy(async (tx) => {
          const f = await fixture(tx);
          await validate(tx, f, newId());
          await tx.query(
            `INSERT INTO growth.${table} (campaign_version_id, ${column}) VALUES ($1, $2)`,
            [f.versionId, value],
          );
        }),
      ).toBe(`${table}_validated`);
    });
  }

  test('the trigger stays enabled after the cases that disabled it inside a refused transaction', async () => {
    expect(
      await count(
        `SELECT 1 FROM pg_trigger WHERE tgname = 'campaigns_approval_guard_update' AND tgenabled = 'O'`,
        [],
      ),
    ).toBe(1);
  });
});
