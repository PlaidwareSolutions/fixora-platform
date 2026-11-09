import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { agreementAcceptanceRepository as repository } from './agreement-repository.js';
import {
  type TestHandle,
  closeTestDatabase,
  constraintOf,
  createContractor,
  newId,
  openTestDatabase,
  rejection,
} from './supply.test-support.js';

/** FIX-CON-002 D-4: the acceptance record is append only, one per company and version label. */
describe('FIX-CON-002 the agreement acceptance record', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);
  const at = new Date('2026-11-09T12:00:00.000Z');

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('an acceptance names its version and time; the same version is recorded once, the first kept', async () => {
    const contractor = await inTx((tx) => createContractor(tx));
    const user = newId();
    expect(await inTx((tx) => repository.latestAcceptance(tx, contractor.id))).toBeUndefined();
    const input = {
      contractorId: contractor.id,
      versionLabel: 'FIXTURE-V1',
      acceptedByUserId: user,
      acceptedAt: at,
    };
    expect(await inTx((tx) => repository.recordAcceptance(tx, input))).toBe(true);
    expect(
      await inTx((tx) =>
        repository.recordAcceptance(tx, { ...input, acceptedAt: new Date(at.getTime() + 1000) }),
      ),
    ).toBe(false);
    const latest = await inTx((tx) => repository.latestAcceptance(tx, contractor.id));
    expect(latest).toMatchObject({ versionLabel: 'FIXTURE-V1', acceptedAt: at });
    expect(await inTx((tx) => repository.acceptanceOf(tx, contractor.id, 'FIXTURE-V2'))).toBe(
      undefined,
    );
  });

  test('the latest acceptance is the most recent version; earlier ones stay', async () => {
    const contractor = await inTx((tx) => createContractor(tx));
    const base = { contractorId: contractor.id, acceptedByUserId: newId() };
    await inTx((tx) =>
      repository.recordAcceptance(tx, { ...base, versionLabel: 'FIXTURE-V1', acceptedAt: at }),
    );
    await inTx((tx) =>
      repository.recordAcceptance(tx, {
        ...base,
        versionLabel: 'FIXTURE-V2',
        acceptedAt: new Date(at.getTime() + 60_000),
      }),
    );
    expect((await inTx((tx) => repository.latestAcceptance(tx, contractor.id)))?.versionLabel).toBe(
      'FIXTURE-V2',
    );
    expect(
      await inTx((tx) => repository.acceptanceOf(tx, contractor.id, 'FIXTURE-V1')),
    ).toMatchObject({ versionLabel: 'FIXTURE-V1' });
  });

  test('an UPDATE, a DELETE and a TRUNCATE are refused by name and a label that is not a token is refused by the table', async () => {
    const contractor = await inTx((tx) => createContractor(tx));
    await inTx((tx) =>
      repository.recordAcceptance(tx, {
        contractorId: contractor.id,
        versionLabel: 'FIXTURE-V1',
        acceptedByUserId: newId(),
        acceptedAt: at,
      }),
    );
    const update = await rejection(
      inTx((tx) =>
        tx.query(
          "UPDATE supply.contractor_agreement_acceptances SET version_label = 'X' WHERE contractor_id = $1",
          [contractor.id],
        ),
      ),
    );
    expect(constraintOf(update)).toBe('contractor_agreement_acceptances_no_update');
    const del = await rejection(
      inTx((tx) =>
        tx.query('DELETE FROM supply.contractor_agreement_acceptances WHERE contractor_id = $1', [
          contractor.id,
        ]),
      ),
    );
    expect(constraintOf(del)).toBe('contractor_agreement_acceptances_append_only');
    const truncate = await rejection(
      inTx((tx) => tx.query('TRUNCATE supply.contractor_agreement_acceptances')),
    );
    expect(constraintOf(truncate)).toBe('contractor_agreement_acceptances_append_only');
    const bad = await rejection(
      inTx((tx) =>
        tx.query(
          "INSERT INTO supply.contractor_agreement_acceptances (contractor_id, version_label, accepted_by_user_id) VALUES ($1, 'has space', $2)",
          [contractor.id, newId()],
        ),
      ),
    );
    expect(constraintOf(bad)).toBe('contractor_agreement_acceptances_version_label_check');
  });
});
