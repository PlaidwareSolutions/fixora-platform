import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/growth.test-support.js';
import {
  type Harness,
  REASON,
  type Staff,
  composeFor,
  draft,
  newStaff,
  staff,
  validated,
  withContext,
} from '../commands/application.test-support.js';

/**
 * FIX-MGMT-010 D-2 on a real PostgreSQL: the two staff lists the Management screen reads, since
 * every other Growth read is by identifier. Newest first, a bounded page with a keyset, the root
 * fields only (no drafter, no decision, no recipient), and whether an audience is already named by
 * a campaign version.
 */
describe('FIX-MGMT-010: the staff lists of campaigns and audiences', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let h: Harness;
  let people: Staff;

  beforeEach(() => {
    h = composeFor(handle.db());
    people = newStaff(h.scripted);
  });

  const ordered = async (table: string): Promise<string[]> =>
    inTx(async (tx) =>
      (
        await tx.query<{ id: string }>(
          `SELECT id FROM growth.${table} ORDER BY created_at DESC, id DESC`,
        )
      ).rows.map((row) => row.id),
    );

  test('campaigns of every state, newest first, as summaries; a page ends with the next keyset', async () => {
    const first = await draft(h.app, inTx, people.drafter);
    const second = await validated(h.app, inTx, people);
    const third = await draft(h.app, inTx, people.drafter);
    const all = await ordered('campaigns');
    expect(new Set(all)).toEqual(new Set([first.campaignId, second.campaignId, third.campaignId]));

    const whole = await h.app.queries.listCampaigns();
    expect(whole.campaigns.map((c) => c.id)).toEqual(all);
    expect(whole.next_after).toBeNull();
    const validatedRow = whole.campaigns.find((c) => c.id === second.campaignId);
    expect(validatedRow).toMatchObject({
      campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
      state: 'VALIDATED',
    });
    // the root only: no drafter, decision, version or run
    expect(Object.keys(validatedRow ?? {}).sort()).toEqual([
      'campaign_type',
      'created_at',
      'display_name',
      'id',
      'state',
      'state_changed_at',
      'version',
    ]);

    const page1 = await h.app.queries.listCampaigns({ limit: '2' });
    expect(page1.campaigns.map((c) => c.id)).toEqual(all.slice(0, 2));
    expect(page1.next_after).toBe(all[1]);
    const page2 = await h.app.queries.listCampaigns({ limit: '2', after: page1.next_after });
    expect(page2.campaigns.map((c) => c.id)).toEqual(all.slice(2));
    expect(page2.next_after).toBeNull();
    // an unknown keyset lists nothing rather than everything
    expect((await h.app.queries.listCampaigns({ after: randomUUID() })).campaigns).toEqual([]);
  });

  test('audiences with their segments, and whether a campaign version names them', async () => {
    const used = await draft(h.app, inTx, people.drafter);
    const free = await inTx((tx) =>
      h.app.commands.createSegment(tx, {
        actor: staff(people.drafter),
        segmentId: randomUUID(),
        newAudienceDefinitionId: randomUUID(),
        audienceDefinitionId: undefined,
        audienceDisplayName: 'Consenting households',
        attribute: 'MARKETING_CONSENT',
        attributeValue: undefined,
        reason: REASON,
      }),
    );
    const listed = await h.app.queries.listAudiences();
    expect(listed.audiences.map((a) => a.id)).toEqual(await ordered('audience_definitions'));
    const usedRow = listed.audiences.find((a) => a.id === used.audienceId);
    expect(usedRow?.in_use).toBe(true);
    expect(usedRow?.segments.length).toBeGreaterThan(0);
    const freeRow = listed.audiences.find((a) => a.id === free.data.audience_definition_id);
    expect(freeRow).toMatchObject({ display_name: 'Consenting households', in_use: false });
    expect(freeRow?.segments).toEqual([free.data]);

    const page = await h.app.queries.listAudiences({ limit: '1' });
    expect(page.audiences).toHaveLength(1);
    expect(page.next_after).toBe(page.audiences[0]?.id);
  });

  test('a malformed page is refused before anything is read', async () => {
    for (const limit of ['0', '101', '1.5', 'ten', '-1', '']) {
      const error = await appRejection(h.app.queries.listCampaigns({ limit }));
      expect(error.code, limit).toBe('GROWTH_REQUEST_INVALID');
      expect(error.details).toEqual({ fields: ['limit'] });
    }
    const error = await appRejection(h.app.queries.listAudiences({ after: 'not-a-uuid' }));
    expect(error.details).toEqual({ fields: ['after'] });
    expect((await h.app.queries.listCampaigns({ limit: '100' })).campaigns).toBeDefined();
  });
});
