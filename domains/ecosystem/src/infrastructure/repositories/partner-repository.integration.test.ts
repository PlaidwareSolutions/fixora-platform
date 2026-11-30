import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  createPartner,
  freshLabel,
  newId,
  refusal,
  useTestDatabase,
} from './ecosystem.test-support.js';
import { partnerRepository } from './partner-repository.js';

/** AC-2 of FIX-ECO-001: the Partner aggregate against a real PostgreSQL (decisions D-2, D-4, D-5). */
describe('FIX-ECO-001: the partner repository', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  test('a partner is created, loaded and found by its key', async () => {
    const partnerKey = freshLabel();
    const created = await inTx((tx) =>
      partnerRepository.createPartner(tx, { partnerKey, displayName: 'Scripted Test Partner' }),
    );
    expect(created).toMatchObject({ partnerKey, displayName: 'Scripted Test Partner' });
    await inTx(async (tx) => {
      expect(await partnerRepository.loadPartner(tx, created.id)).toEqual(created);
      expect(await partnerRepository.findPartnerByKey(tx, partnerKey)).toEqual(created);
      expect(await partnerRepository.loadPartner(tx, newId())).toBeUndefined();
    });
  });

  test('a partner key is used once (the ingress label is unambiguous)', async () => {
    const partnerKey = freshLabel();
    await inTx((tx) => partnerRepository.createPartner(tx, { partnerKey, displayName: 'One' }));
    const refused = await refusal(
      inTx((tx) => partnerRepository.createPartner(tx, { partnerKey, displayName: 'Two' })),
    );
    expect(refused).toEqual({
      code: 'ECOSYSTEM_WRITE_CONFLICT',
      constraint: 'partners_partner_key_key',
    });
  });

  test('a partner key outside the provider-label format and a multi-line name are refused by the schema', async () => {
    for (const [partnerKey, displayName, constraint] of [
      ['Upper', 'Name', 'partners_partner_key_check'],
      ['-lead', 'Name', 'partners_partner_key_check'],
      [freshLabel(), 'two\nlines', 'partners_display_name_check'],
      [freshLabel(), '   ', 'partners_display_name_check'],
    ] as const) {
      const refused = await refusal(
        inTx((tx) =>
          tx.query('INSERT INTO ecosystem.partners (partner_key, display_name) VALUES ($1, $2)', [
            partnerKey,
            displayName,
          ]),
        ),
      );
      expect(refused.constraint, partnerKey).toBe(constraint);
    }
  });

  test('a partner is append only: UPDATE, DELETE and TRUNCATE are refused', async () => {
    const partner = await inTx((tx) => createPartner(tx));
    for (const sql of [
      "UPDATE ecosystem.partners SET display_name = 'Renamed' WHERE id = $1",
      'DELETE FROM ecosystem.partners WHERE id = $1',
    ]) {
      const refused = await refusal(inTx((tx) => tx.query(sql, [partner.id])));
      expect(refused.constraint, sql).toBe('partners_append_only');
    }
    const truncate = await refusal(inTx((tx) => tx.query('TRUNCATE ecosystem.partners CASCADE')));
    expect(truncate.constraint).toBe('partners_append_only');
  });

  test('organizations are added to a known partner only, listed, and append only', async () => {
    const partner = await inTx((tx) => createPartner(tx));
    const first = await inTx((tx) =>
      partnerRepository.addOrganization(tx, partner.id, { displayName: 'North Division' }),
    );
    const second = await inTx((tx) =>
      partnerRepository.addOrganization(tx, partner.id, { displayName: 'South Division' }),
    );
    expect(
      (await inTx((tx) => partnerRepository.listOrganizations(tx, partner.id))).map((o) => o.id),
    ).toEqual([first.id, second.id]);
    const unknown = await refusal(
      inTx((tx) => partnerRepository.addOrganization(tx, newId(), { displayName: 'Orphan' })),
    );
    expect(unknown.code).toBe('ECOSYSTEM_PARTNER_NOT_FOUND');
    const update = await refusal(
      inTx((tx) =>
        tx.query("UPDATE ecosystem.partner_organizations SET display_name = 'x' WHERE id = $1", [
          first.id,
        ]),
      ),
    );
    expect(update.constraint).toBe('partner_organizations_append_only');
  });

  test('a malformed input is a TypeError before any statement and names no value', async () => {
    await expect(
      inTx((tx) =>
        partnerRepository.createPartner(tx, { partnerKey: 'Bad Key', displayName: 'x' }),
      ),
    ).rejects.toThrow(/^createPartner: partnerKey must be a provider label$/);
  });
});
