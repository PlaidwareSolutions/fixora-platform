import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { SYSTEM_ACTORS } from '@fixora/platform-events';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type TestHandle,
  closeTestDatabase,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { derivedOperationId } from './job-runtime.js';
import {
  DAY,
  T0,
  buildJobRig,
  day,
  outboxRefusing,
  seedCredential,
} from './support.test-support.js';

/**
 * FIX-SUP-004 AC-03 (decisions D-6, D-7) on PostgreSQL: a scan moves a credential past its expiry
 * through EXPIRING to EXPIRED, with an audit row and an event beside each move, in the credential's
 * own transaction; it is safe to repeat; the warning window is a governed placeholder (unset marks
 * nothing early); a failing credential does not stop the run and leaves nothing behind.
 */

const actorId = (key: string): string => {
  const entry = SYSTEM_ACTORS.entries.find((candidate) => candidate.key === key);
  if (entry === undefined) throw new Error(`no actor ${key}`);
  return entry.actor_id;
};

describe('FIX-SUP-004: the expiration scans', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  const statusOf = async (id: string): Promise<string | undefined> =>
    (
      await db().transaction((tx) =>
        tx.query<{ status: string }>('SELECT status FROM supply.credentials WHERE id = $1', [id]),
      )
    ).rows[0]?.status;
  const typesOf = async (id: string): Promise<string[]> =>
    (await readOutboxEvents(db(), { aggregateId: id })).map((row) =>
      row.event_type.replace('fixora.marketplace_supply.', ''),
    );

  test('AC-03: a verified licence past its expiry reaches EXPIRED through EXPIRING, with two audit rows and two events', async () => {
    const rig = buildJobRig(db());
    const credential = await seedCredential(db(), { kind: 'LICENSE', expiresAt: day(30) });
    // still in date: nothing happens
    const early = await rig.run(rig.worker.credentialExpirationScan);
    expect(early.outcome).toBe('succeeded');
    expect(await statusOf(credential.id)).toBe('VERIFIED');
    expect(await typesOf(credential.id)).toEqual([]);

    rig.clock.now = day(31);
    const result = await rig.run(rig.worker.credentialExpirationScan);
    expect(result.outcome).toBe('succeeded');
    expect(await statusOf(credential.id)).toBe('EXPIRED');
    const rows = await readOutboxEvents(db(), { aggregateId: credential.id });
    expect(
      rows.map((row) => row.event_type.replace('fixora.marketplace_supply.', '')).sort(),
    ).toEqual(['credential_expired', 'credential_expiring']);
    for (const row of rows) {
      expect(row).toMatchObject({
        aggregate_type: 'Credential',
        actor_type: 'system',
        actor_id: actorId('supply.credential-expiration-scan'),
        market_id: null,
      });
      expect(row.payload_json).toMatchObject({ credential_id: credential.id, kind: 'LICENSE' });
    }
    const expired = rows.find((row) => row.event_type.endsWith('credential_expired'));
    expect(expired?.payload_json).toMatchObject({ status: 'EXPIRED' });
    // no licence number leaves Supply
    expect(JSON.stringify(rows)).not.toContain('needle-license-number-SUP4');
    expect(
      rig.audits.filter((row) => row.resourceId === credential.id).map((row) => row.action),
    ).toEqual(['credential.mark-expiring', 'credential.expire']);
    expect(
      rig.audits.every((row) => row.actorId === actorId('supply.credential-expiration-scan')),
    ).toBe(true);
  });

  test('AC-03: a scan is safe to repeat: the second run changes nothing and appends nothing', async () => {
    const rig = buildJobRig(db());
    const credential = await seedCredential(db(), { kind: 'LICENSE', expiresAt: day(1) });
    rig.clock.now = day(2);
    const first = await rig.run(rig.worker.credentialExpirationScan);
    expect(first.summary).toMatchObject({ scanned: 1, failed: 0 });
    const eventsAfterFirst = (await readOutboxEvents(db(), { aggregateId: credential.id })).length;
    const second = await rig.run(rig.worker.credentialExpirationScan);
    expect(second.summary).toMatchObject({ scanned: 0, failed: 0 });
    expect(await statusOf(credential.id)).toBe('EXPIRED');
    expect((await readOutboxEvents(db(), { aggregateId: credential.id })).length).toBe(
      eventsAfterFirst,
    );
  });

  test('two scans racing over one credential move it once: one pair of events', async () => {
    const rig = buildJobRig(db());
    const credential = await seedCredential(db(), { kind: 'OTHER', expiresAt: day(1) });
    rig.clock.now = day(2);
    await Promise.all([
      rig.run(rig.worker.credentialExpirationScan),
      rig.run(rig.worker.credentialExpirationScan),
    ]);
    expect(await statusOf(credential.id)).toBe('EXPIRED');
    expect((await typesOf(credential.id)).sort()).toEqual([
      'credential_expired',
      'credential_expiring',
    ]);
  });

  test('a credential already EXPIRING past its expiry is moved to EXPIRED with one event', async () => {
    const rig = buildJobRig(db());
    const credential = await seedCredential(db(), {
      kind: 'LICENSE',
      expiresAt: day(1),
      status: 'EXPIRING',
    });
    rig.clock.now = day(2);
    await rig.run(rig.worker.credentialExpirationScan);
    expect(await statusOf(credential.id)).toBe('EXPIRED');
    expect(await typesOf(credential.id)).toEqual(['credential_expired']);
  });

  test('the warning window is a placeholder: unset marks nothing early; set, it marks EXPIRING inside it only', async () => {
    const unset = buildJobRig(db(), {}, null);
    const soon = await seedCredential(db(), { kind: 'LICENSE', expiresAt: day(5) });
    await unset.run(unset.worker.credentialExpirationScan);
    expect(await statusOf(soon.id)).toBe('VERIFIED');
    expect(await typesOf(soon.id)).toEqual([]);

    const windowed = buildJobRig(db(), {}, 10 * DAY);
    const far = await seedCredential(db(), { kind: 'LICENSE', expiresAt: day(60) });
    await windowed.run(windowed.worker.credentialExpirationScan);
    expect(await statusOf(soon.id)).toBe('EXPIRING');
    expect(await typesOf(soon.id)).toEqual(['credential_expiring']);
    expect(await statusOf(far.id)).toBe('VERIFIED');
    // it still counts as current until its time, and the next scan past it expires it
    windowed.clock.now = day(6);
    await windowed.run(windowed.worker.credentialExpirationScan);
    expect(await statusOf(soon.id)).toBe('EXPIRED');
    expect((await typesOf(soon.id)).sort()).toEqual(['credential_expired', 'credential_expiring']);
  });

  test('the insurance scan takes insurance only and the credential scan everything else', async () => {
    const rig = buildJobRig(db());
    const insurance = await seedCredential(db(), { kind: 'INSURANCE', expiresAt: day(1) });
    const licence = await seedCredential(db(), { kind: 'LICENSE', expiresAt: day(1) });
    rig.clock.now = day(2);
    await rig.run(rig.worker.credentialExpirationScan);
    expect(await statusOf(licence.id)).toBe('EXPIRED');
    expect(await statusOf(insurance.id)).toBe('VERIFIED');
    await rig.run(rig.worker.insuranceExpirationScan);
    expect(await statusOf(insurance.id)).toBe('EXPIRED');
    const rows = await readOutboxEvents(db(), { aggregateId: insurance.id });
    expect(rows.every((row) => row.actor_id === actorId('supply.insurance-expiration-scan'))).toBe(
      true,
    );
    expect(JSON.stringify(rows)).not.toContain('needle-policy-number-SUP4');
    expect(JSON.stringify(rows)).not.toContain('Needle Carrier SUP4');
  });

  test('a failing credential does not stop the run, leaves nothing behind, and is retried safely', async () => {
    const broken = await seedCredential(db(), { kind: 'LICENSE', expiresAt: day(1) });
    const fine = await seedCredential(db(), { kind: 'LICENSE', expiresAt: day(1) });
    const refusing = buildJobRig(db(), { outbox: outboxRefusing([broken.id]) });
    refusing.clock.now = day(2);
    const result = await refusing.run(refusing.worker.credentialExpirationScan);
    expect(result.outcome).toBe('partial');
    expect(result.summary).toMatchObject({ failed: 1 });
    expect(await statusOf(fine.id)).toBe('EXPIRED');
    // the broken one's whole move rolled back: status, events, audit rows, operation ids
    expect(await statusOf(broken.id)).toBe('VERIFIED');
    expect(await typesOf(broken.id)).toEqual([]);
    const scanAudits = await readAuditEvents(db(), {
      actorId: actorId('supply.credential-expiration-scan'),
    });
    expect(scanAudits.filter((row) => row.resource_id === broken.id)).toEqual([]);
    expect(scanAudits.filter((row) => row.resource_id === fine.id)).toHaveLength(2);
    const operations = await db().transaction((tx) =>
      tx.query('SELECT 1 FROM supply.aggregate_operations WHERE aggregate_id = $1', [broken.id]),
    );
    expect(operations.rows).toEqual([]);
    // a later run with a working outbox finishes it
    const healthy = buildJobRig(db());
    healthy.clock.now = day(2);
    const retry = await healthy.run(healthy.worker.credentialExpirationScan);
    expect(retry.outcome).toBe('succeeded');
    expect(await statusOf(broken.id)).toBe('EXPIRED');
  });

  test('a stopped scan moves nothing and says so', async () => {
    const rig = buildJobRig(db());
    const credential = await seedCredential(db(), { kind: 'LICENSE', expiresAt: day(1) });
    rig.clock.now = day(2);
    const result = await rig.run(rig.worker.credentialExpirationScan, { aborted: true });
    expect(result.outcome).toBe('interrupted');
    expect(await statusOf(credential.id)).toBe('VERIFIED');
    expect(await typesOf(credential.id)).toEqual([]);
    await rig.run(rig.worker.credentialExpirationScan);
  });

  test('the derived operation id is stable, per operation and per credential', () => {
    const a = derivedOperationId('expireCredential', '11111111-1111-4111-8111-111111111111');
    expect(derivedOperationId('expireCredential', '11111111-1111-4111-8111-111111111111')).toBe(a);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(
      derivedOperationId('markCredentialExpiring', '11111111-1111-4111-8111-111111111111'),
    ).not.toBe(a);
    expect(derivedOperationId('expireCredential', '22222222-2222-4222-8222-222222222222')).not.toBe(
      a,
    );
    expect(T0.getTime()).toBeGreaterThan(0);
  });
});
