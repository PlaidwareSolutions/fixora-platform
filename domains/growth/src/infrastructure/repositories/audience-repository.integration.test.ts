import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { audienceRepository as repo } from './audience-repository.js';
import { campaignRepository } from './campaign-repository.js';
import {
  appRejection,
  createAudience,
  createCampaign,
  deferred,
  newId,
  REGION_ID,
  refusal,
  useTestDatabase,
} from './growth.test-support.js';

/**
 * AC-2 of FIX-GROW-001: the AudienceDefinition aggregate against a real PostgreSQL (decisions D-1,
 * D-7, D-26; OD-W9-07). Segments use the founder's allowlist only; equipment type and past
 * service are refused until counsel answers; a definition a campaign version names gains no
 * segment.
 */
describe('FIX-GROW-001: the audience repository', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });

  test('a definition takes segments on the open allowlist; marketing consent carries no value', async () => {
    const audience = await inTx((tx) =>
      repo.createAudienceDefinition(tx, { displayName: 'Open region homeowners' }),
    );
    await inTx((tx) =>
      repo.addSegment(tx, audience.id, {
        attribute: 'OPEN_SERVICE_REGION',
        attributeValue: REGION_ID,
      }),
    );
    const consent = await inTx((tx) =>
      repo.addSegment(tx, audience.id, { attribute: 'MARKETING_CONSENT', attributeValue: null }),
    );
    await inTx((tx) =>
      repo.addSegment(tx, audience.id, {
        attribute: 'COMMUNICATION_PREFERENCE',
        attributeValue: 'IN_APP',
      }),
    );
    expect(
      (await inTx((tx) => repo.listSegments(tx, audience.id))).map((s) => s.attribute),
    ).toEqual(['OPEN_SERVICE_REGION', 'MARKETING_CONSENT', 'COMMUNICATION_PREFERENCE']);
    expect(await inTx((tx) => repo.loadSegment(tx, consent.id))).toMatchObject({
      attribute: 'MARKETING_CONSENT',
      attributeValue: null,
    });
    await expect(
      inTx((tx) =>
        repo.addSegment(tx, audience.id, { attribute: 'MARKETING_CONSENT', attributeValue: 'yes' }),
      ),
    ).rejects.toThrow(/^addSegment: attributeValue must be/);
    const missing = await appRejection(
      inTx((tx) =>
        repo.addSegment(tx, newId(), { attribute: 'MARKETING_CONSENT', attributeValue: null }),
      ),
    );
    expect(missing.code).toBe('GROWTH_AUDIENCE_DEFINITION_NOT_FOUND');
  });

  test('OD-W9-07: equipment type and past service are refused until counsel answers; anything off the allowlist is refused', async () => {
    const audience = await inTx((tx) =>
      repo.createAudienceDefinition(tx, { displayName: 'Gated attributes' }),
    );
    for (const attribute of ['EQUIPMENT_TYPE', 'PAST_SERVICE'] as const) {
      const refused = await refusal(
        inTx((tx) => repo.addSegment(tx, audience.id, { attribute, attributeValue: 'FURNACE' })),
      );
      expect(refused, attribute).toEqual({
        code: 'GROWTH_WRITE_REJECTED',
        constraint: 'segments_attribute_gated_check',
      });
    }
    for (const attribute of ['DIAGNOSIS_OUTCOME', 'PROPERTY_ON_FILE', 'HOUSEHOLD_ROLE']) {
      const raw = await refusal(
        inTx((tx) =>
          tx.query(
            "INSERT INTO growth.segments (audience_definition_id, attribute, attribute_value) VALUES ($1, $2, 'x')",
            [audience.id, attribute],
          ),
        ),
      );
      expect(raw.constraint, attribute).toBe('segments_attribute_check');
    }
    const valueless = await refusal(
      inTx((tx) =>
        tx.query(
          "INSERT INTO growth.segments (audience_definition_id, attribute) VALUES ($1, 'OPEN_SERVICE_REGION')",
          [audience.id],
        ),
      ),
    );
    expect(valueless.constraint).toBe('segments_value_presence_check');
    // review m-4: a segment value is a code or a uuid, so no address or name can be a criterion
    for (const value of ['jane@example.com', 'Jane Doe', '12 Elm Street', 'region-tx-austin']) {
      const free = await refusal(
        inTx((tx) =>
          tx.query(
            "INSERT INTO growth.segments (audience_definition_id, attribute, attribute_value) VALUES ($1, 'OPEN_SERVICE_REGION', $2)",
            [audience.id, value],
          ),
        ),
      );
      expect(free.constraint, value).toBe('segments_attribute_value_check');
      await expect(
        inTx((tx) =>
          repo.addSegment(tx, audience.id, {
            attribute: 'OPEN_SERVICE_REGION',
            attributeValue: value,
          }),
        ),
        value,
      ).rejects.toThrow(/^addSegment: attributeValue must be/);
    }
    expect(await inTx((tx) => repo.listSegments(tx, audience.id))).toEqual([]);
  });

  test('definitions and segments are append only', async () => {
    const audience = await inTx((tx) => createAudience(tx));
    const [segment] = await inTx((tx) => repo.listSegments(tx, audience.id));
    for (const [sql, id, constraint] of [
      [
        "UPDATE growth.audience_definitions SET display_name = 'x' WHERE id = $1",
        audience.id,
        'audience_definitions_append_only',
      ],
      [
        'DELETE FROM growth.audience_definitions WHERE id = $1',
        audience.id,
        'audience_definitions_append_only',
      ],
      [
        "UPDATE growth.segments SET attribute_value = 'REGION_OTHER' WHERE id = $1",
        segment?.id ?? '',
        'segments_append_only',
      ],
      ['DELETE FROM growth.segments WHERE id = $1', segment?.id ?? '', 'segments_append_only'],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [id])))).constraint, sql).toBe(constraint);
    }
  });

  test('invariant 4 through the audience: a definition a campaign version names gains no segment', async () => {
    const audience = await inTx((tx) => createAudience(tx));
    const campaign = await inTx((tx) => createCampaign(tx));
    await inTx((tx) =>
      campaignRepository.createVersion(tx, campaign.id, campaign.version, {
        audienceDefinitionId: audience.id,
      }),
    );
    const refused = await appRejection(
      inTx((tx) =>
        repo.addSegment(tx, audience.id, { attribute: 'MARKETING_CONSENT', attributeValue: null }),
      ),
    );
    expect(refused.code).toBe('GROWTH_WRITE_CONFLICT');
    expect(await inTx((tx) => repo.listSegments(tx, audience.id))).toHaveLength(1);
  });

  test('D-26: a segment insert racing a version that names the definition waits and is then refused', async () => {
    const audience = await inTx((tx) => createAudience(tx));
    const campaign = await inTx((tx) => createCampaign(tx));
    const named = deferred();
    const release = deferred();
    const naming = db().transaction(async (tx) => {
      await tx.query(
        'INSERT INTO growth.campaign_versions (campaign_id, version_number, audience_definition_id) VALUES ($1, 1, $2)',
        [campaign.id, audience.id],
      );
      named.resolve();
      await release.promise;
    });
    await named.promise;
    const insert = refusal(
      db().transaction((tx) =>
        tx.query(
          "INSERT INTO growth.segments (audience_definition_id, attribute) VALUES ($1, 'MARKETING_CONSENT')",
          [audience.id],
        ),
      ),
    );
    const waiting = async () =>
      (
        await inTx((tx) =>
          tx.query(
            `SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
             WHERE NOT l.granted AND a.datname = current_database()`,
          ),
        )
      ).rows.length;
    for (let i = 0; i < 100 && (await waiting()) === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(await waiting()).toBeGreaterThan(0);
    release.resolve();
    await naming;
    expect((await insert).constraint).toBe('segments_definition_in_use');
  });
});
