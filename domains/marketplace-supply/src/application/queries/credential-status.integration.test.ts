import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { TechnicianView } from '../../contracts/application.js';
import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { type Rig, buildRig, newOperation } from '../commands/application.test-support.js';

/**
 * FIX-TECH-014 D-2 on PostgreSQL: `GetMyCredentialStatus`, the technician's own credential status.
 * One snapshot of the account status, the credentials the technician holds (never the company's) and
 * the eligibility answer, which is exactly `GetTechnicianEligibility`'s. The domain's own guard
 * refuses every record that is not the caller's; the resolver answers the caller's own record in any
 * status. The read writes nothing. The route's authorisation is the API's Supply matrix.
 */

const user = (userId: string) => ({ type: 'user', userId }) as const;
const FIXTURE = 'FIXTURE_TECH014_CODE';

describe('FIX-TECH-014: the technician own credential status', () => {
  let handle: TestHandle | undefined;
  let rig: Rig | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const r = (): Rig => {
    if (rig === undefined) throw new Error('rig not initialised');
    return rig;
  };

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    rig = buildRig(db(), createMemoryObjectStore({ now: () => new Date('2026-11-27T12:00:00Z') }));
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });
  beforeEach(() => {
    const c = r().control;
    c.scope = [];
    c.gate = 'allow';
    c.requirements = { codes: [FIXTURE] };
    c.block = 'CLEAR';
    c.area = 'COVERED';
  });

  const staff = newId();
  const admin = newId();

  /** A technician of a new company with its person, at PROFILE_STARTED (the commands, no SQL). */
  async function ownTechnician(): Promise<{
    contractorId: string;
    technician: TechnicianView;
    userId: string;
  }> {
    const contractorId = (
      await r().run((tx) =>
        r().app.commands.createContractor(tx, {
          actor: user(staff),
          operationId: newOperation(),
          body: { legal_name: 'Fixture Heating LLC' },
        }),
      )
    ).data.id;
    const userId = newId();
    const slot = (
      await r().run((tx) =>
        r().app.commands.inviteTechnician(tx, {
          actor: user(admin),
          operationId: newOperation(),
          contractorId,
          body: undefined,
        }),
      )
    ).data;
    const technician = (
      await r().run((tx) =>
        r().app.commands.createTechnicianProfile(tx, {
          actor: user(userId),
          operationId: newOperation(),
          technicianId: slot.id,
          body: { expected_version: slot.version },
        }),
      )
    ).data;
    // a covered service zone, so the only reasons left are the ones a test sets up
    const version = (await r().app.queries.getServiceZones({ contractorId })).version;
    const regionId = newId();
    await r().run((tx) =>
      r().app.commands.setServiceZones(tx, {
        actor: user(admin),
        operationId: newOperation(),
        scope: { contractorId },
        confirmedRegionIds: [regionId],
        body: { expected_version: version, zones: [{ service_region_id: regionId }] },
      }),
    );
    return { contractorId, technician, userId };
  }

  /** Test data: a credential row in a stated status (the scans and decisions are other suites'). */
  async function credentialRow(
    contractorId: string,
    technicianId: string | null,
    status: 'VERIFIED' | 'EXPIRING' | 'EXPIRED',
    expiresAt: string,
  ): Promise<string> {
    return db().transaction(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO supply.credentials
           (contractor_id, technician_id, kind, credential_code, status, submitted_at, expires_at,
            decided_at, decided_by_user_id)
         VALUES ($1, $2, 'OTHER', $3, $4, now() - interval '2 days', $5, now() - interval '1 day', $6)
         RETURNING id`,
        [contractorId, technicianId, FIXTURE, status, expiresAt, newId()],
      );
      const id = rows[0]?.id;
      if (id === undefined) throw new Error('no credential row');
      return id;
    });
  }

  const writes = async (): Promise<string> =>
    db().transaction(async (tx) =>
      JSON.stringify(
        (
          await tx.query(
            `SELECT (SELECT count(*) FROM supply.technicians) AS t,
                    (SELECT coalesce(sum(version), 0) FROM supply.technicians) AS tv,
                    (SELECT count(*) FROM supply.credentials) AS c,
                    (SELECT coalesce(sum(version), 0) FROM supply.credentials) AS cv,
                    (SELECT count(*) FROM platform.outbox_events) AS o,
                    (SELECT count(*) FROM supply.aggregate_operations) AS ops`,
          )
        ).rows,
      ),
    );

  test('one snapshot: the account status, the technician-held credentials in every server state, and the eligibility answer of GetTechnicianEligibility', async () => {
    const { contractorId, technician, userId } = await ownTechnician();
    const verified = await credentialRow(
      contractorId,
      technician.id,
      'VERIFIED',
      '2035-01-01T00:00:00Z',
    );
    const expiring = await credentialRow(
      contractorId,
      technician.id,
      'EXPIRING',
      '2035-02-01T00:00:00Z',
    );
    const expired = await credentialRow(
      contractorId,
      technician.id,
      'EXPIRED',
      '2026-01-01T00:00:00Z',
    );
    // the company's own credential is not the technician's to read (D-3)
    const companyHeld = await credentialRow(contractorId, null, 'VERIFIED', '2035-01-01T00:00:00Z');
    expect(await r().app.queries.contractorOfOwnTechnicianRecord(technician.id, userId)).toBe(
      contractorId,
    );

    const before = await writes();
    const status = await r().app.queries.getMyCredentialStatus(technician.id, userId);
    expect(await writes()).toBe(before);

    expect(status.technician_id).toBe(technician.id);
    expect(status.technician_status).toBe('PROFILE_STARTED');
    expect(
      status.credentials.map((credential) => [credential.id, credential.status]).sort(),
    ).toEqual(
      [
        [verified, 'VERIFIED'],
        [expiring, 'EXPIRING'],
        [expired, 'EXPIRED'],
      ].sort(),
    );
    expect(status.credentials.map((credential) => credential.id)).not.toContain(companyHeld);
    for (const credential of status.credentials) {
      // no licence or policy number, decider or document key: the restricted DTO only
      expect(Object.keys(credential).sort()).toEqual(
        [
          'contractor_id',
          'credential_code',
          'decision_reason_code',
          'expires_at',
          'id',
          'kind',
          'status',
          'technician_id',
          'version',
        ].sort(),
      );
    }
    // the same function answers the administrator's read and the technician's own
    expect(status.eligibility).toEqual(
      await r().app.queries.getTechnicianEligibility(technician.id),
    );
    expect(status.eligibility.reason_codes).toEqual(['TECHNICIAN_NOT_ACTIVE']);
  });

  test("Trust & Risk's block is stated as ELIGIBILITY_BLOCKED, an unknown block state as BLOCK_STATE_UNKNOWN, never as a pass", async () => {
    const { contractorId, technician, userId } = await ownTechnician();
    await credentialRow(contractorId, technician.id, 'VERIFIED', '2035-01-01T00:00:00Z');
    r().control.block = 'BLOCKED';
    const blocked = await r().app.queries.getMyCredentialStatus(technician.id, userId);
    expect([blocked.eligibility.eligible, blocked.eligibility.reason_codes]).toEqual([
      false,
      ['TECHNICIAN_NOT_ACTIVE', 'ELIGIBILITY_BLOCKED'],
    ]);
    r().control.block = 'reject';
    const unknown = await r().app.queries.getMyCredentialStatus(technician.id, userId);
    expect(unknown.eligibility.reason_codes).toContain('BLOCK_STATE_UNKNOWN');
    expect(unknown.eligibility.eligible).toBe(false);
  });

  test("the caller's own record is answered in any status; every other record is SUPPLY_TECHNICIAN_NOT_FOUND and resolves to nothing", async () => {
    const own = await ownTechnician();
    const suspended = await r().run((tx) =>
      // PROFILE_STARTED cannot be suspended: deactivation stands in for a closed record here, and
      // the suspended record is the API suite's (a real ACTIVE technician suspended by staff)
      r().app.commands.deactivateTechnician(tx, {
        actor: user(admin),
        operationId: newOperation(),
        technicianId: own.technician.id,
        body: { expected_version: own.technician.version, reason_code: 'FIXTURE_REASON' },
      }),
    );
    expect(suspended.data.status).toBe('INACTIVE');
    expect(
      await r().app.queries.contractorOfOwnTechnicianRecord(own.technician.id, own.userId),
    ).toBe(own.contractorId);
    expect(
      (await r().app.queries.getMyCredentialStatus(own.technician.id, own.userId))
        .technician_status,
    ).toBe('INACTIVE');

    const someoneElse = newId();
    expect(
      (await appRejection(r().app.queries.getMyCredentialStatus(own.technician.id, someoneElse)))
        .code,
    ).toBe('SUPPLY_TECHNICIAN_NOT_FOUND');
    expect(
      (await appRejection(r().app.queries.getMyCredentialStatus(newId(), own.userId))).code,
    ).toBe('SUPPLY_TECHNICIAN_NOT_FOUND');
    expect(
      await r().app.queries.contractorOfOwnTechnicianRecord(own.technician.id, someoneElse),
    ).toBe(undefined);
    expect(await r().app.queries.contractorOfOwnTechnicianRecord(newId(), own.userId)).toBe(
      undefined,
    );
    expect(await r().app.queries.contractorOfOwnTechnicianRecord('not-a-uuid', own.userId)).toBe(
      undefined,
    );
    // an invited slot has no person: nobody's own
    const slot = (
      await r().run((tx) =>
        r().app.commands.inviteTechnician(tx, {
          actor: user(admin),
          operationId: newOperation(),
          contractorId: own.contractorId,
          body: undefined,
        }),
      )
    ).data;
    expect(await r().app.queries.contractorOfOwnTechnicianRecord(slot.id, own.userId)).toBe(
      undefined,
    );
    expect(
      (await appRejection(r().app.queries.getMyCredentialStatus(slot.id, own.userId))).code,
    ).toBe('SUPPLY_TECHNICIAN_NOT_FOUND');
  });
});
