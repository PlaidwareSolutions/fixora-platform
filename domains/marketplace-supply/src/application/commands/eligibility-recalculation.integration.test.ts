import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { jobRepository } from '../../infrastructure/repositories/job-repository.js';
import {
  type TestHandle,
  closeTestDatabase,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { technicianRepository } from '../../infrastructure/repositories/technician-repository.js';
import { contractorRepository } from '../../infrastructure/repositories/contractor-repository.js';
import { buildJobRig, day, seedCredential } from './support.test-support.js';

/**
 * FIX-SUP-004 D-9 on PostgreSQL: after a consumer has left a request, `EligibilityRecalculation`
 * re-evaluates every ACTIVE technician from the authoritative inputs and records a decision only when
 * it differs from the previous one; the record is a history, never the source of truth (a credential
 * past its expiry is not current even while its status says VERIFIED, invariant 3); requests are
 * done only after a full pass; a stopped run leaves them pending.
 */

interface Control {
  block: 'CLEAR' | 'BLOCKED' | 'UNKNOWN' | 'fails';
  requirements: 'none' | 'fails' | { codes: string[] };
}

describe('FIX-SUP-004: EligibilityRecalculation', () => {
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

  const control: Control = { block: 'CLEAR', requirements: { codes: ['FIXTURE_CODE'] } };
  const rig = () =>
    buildJobRig(db(), {
      blocks: {
        blockStateOf: () =>
          control.block === 'fails'
            ? Promise.reject(new Error('no answer'))
            : Promise.resolve(control.block),
      },
      requirements: {
        requirementsFor: () =>
          control.requirements === 'fails'
            ? Promise.reject(new Error('no answer'))
            : Promise.resolve(
                control.requirements === 'none'
                  ? null
                  : {
                      policyName: 'supply.eligibility.fixture',
                      policyVersion: 2,
                      requiredCredentialCodes: control.requirements.codes,
                      requiredSkillIds: [],
                    },
              ),
      },
    });

  async function activeTechnician(
    status = 'ACTIVE',
  ): Promise<{ id: string; contractorId: string }> {
    return db().transaction(async (tx) => {
      const contractor = await contractorRepository.createContractor(tx, {
        legalName: 'Fixture LLC',
      });
      const technician = await technicianRepository.createTechnician(tx, {
        contractorId: contractor.id,
      });
      await tx.query('UPDATE supply.technicians SET user_id = $2, status = $3 WHERE id = $1', [
        technician.id,
        newId(),
        status,
      ]);
      // a zone naming a region, so the service-area port is asked (the fake answers COVERED)
      await tx.query(
        'INSERT INTO supply.service_zones (contractor_id, service_region_id) VALUES ($1, $2)',
        [contractor.id, newId()],
      );
      return { id: technician.id, contractorId: contractor.id };
    });
  }
  const request = (
    reason: 'POLICY_VERSION_ACTIVATED' | 'ELIGIBILITY_BLOCK_CREATED' | 'ELIGIBILITY_BLOCK_CLEARED',
  ) =>
    db().transaction((tx) =>
      jobRepository.recordRecalculationRequest(tx, { reason, triggerEventId: newId() }),
    );
  const decisions = async (technicianId: string) =>
    (
      await db().transaction((tx) =>
        tx.query<{ eligible: boolean; reason_codes: string[]; policy_name: string | null }>(
          'SELECT eligible, reason_codes, policy_name FROM supply.eligibility_decisions WHERE technician_id = $1 ORDER BY evaluated_at, created_at',
          [technicianId],
        ),
      )
    ).rows;
  const pending = async (): Promise<number> =>
    Number(
      (
        await db().transaction((tx) =>
          tx.query<{ n: string }>(
            "SELECT count(*) AS n FROM supply.eligibility_recalculation_requests WHERE status = 'PENDING'",
          ),
        )
      ).rows[0]?.n ?? 0,
    );

  test('with no request nothing is evaluated; with one, every ACTIVE technician gets a decision and the request is done', async () => {
    const r = rig();
    const idle = await r.run(r.worker.eligibilityRecalculationJob);
    expect(idle.summary).toMatchObject({ requests: 0, evaluated: 0 });

    const covered = await activeTechnician();
    await seedCredential(db(), {
      kind: 'LICENSE',
      expiresAt: day(30),
      contractorId: covered.contractorId,
    });
    const bare = await activeTechnician();
    const notActive = await activeTechnician('SUSPENDED');
    await request('POLICY_VERSION_ACTIVATED');
    const result = await r.run(r.worker.eligibilityRecalculationJob);
    expect(result.outcome).toBe('succeeded');
    expect(await decisions(covered.id)).toEqual([
      { eligible: true, reason_codes: [], policy_name: 'supply.eligibility.fixture' },
    ]);
    expect(await decisions(bare.id)).toEqual([
      {
        eligible: false,
        reason_codes: ['CREDENTIAL_NOT_CURRENT'],
        policy_name: 'supply.eligibility.fixture',
      },
    ]);
    expect(await decisions(notActive.id)).toEqual([]);
    expect(await pending()).toBe(0);
  });

  test('a block, its clearing and an expiry each change the decision; an unchanged result records nothing', async () => {
    const r = rig();
    const technician = await activeTechnician();
    await seedCredential(db(), {
      kind: 'LICENSE',
      expiresAt: day(30),
      contractorId: technician.contractorId,
    });
    await request('POLICY_VERSION_ACTIVATED');
    await r.run(r.worker.eligibilityRecalculationJob);
    expect(await decisions(technician.id)).toHaveLength(1);

    // nothing changed: a new request records no new decision (change only), and is done
    await request('ELIGIBILITY_BLOCK_CLEARED');
    await r.run(r.worker.eligibilityRecalculationJob);
    expect(await decisions(technician.id)).toHaveLength(1);
    expect(await pending()).toBe(0);

    control.block = 'BLOCKED';
    await request('ELIGIBILITY_BLOCK_CREATED');
    r.clock.now = day(1);
    await r.run(r.worker.eligibilityRecalculationJob);
    const afterBlock = await decisions(technician.id);
    expect(afterBlock.at(-1)).toMatchObject({
      eligible: false,
      reason_codes: ['ELIGIBILITY_BLOCKED'],
    });

    control.block = 'CLEAR';
    await request('ELIGIBILITY_BLOCK_CLEARED');
    r.clock.now = day(2);
    await r.run(r.worker.eligibilityRecalculationJob);
    expect((await decisions(technician.id)).at(-1)).toMatchObject({
      eligible: true,
      reason_codes: [],
    });

    // invariant 3: past its expiry the credential is not current although its status still says VERIFIED
    await request('POLICY_VERSION_ACTIVATED');
    r.clock.now = day(31);
    await r.run(r.worker.eligibilityRecalculationJob);
    expect((await decisions(technician.id)).at(-1)).toMatchObject({
      eligible: false,
      reason_codes: ['CREDENTIAL_NOT_CURRENT'],
    });
    expect(await decisions(technician.id)).toHaveLength(4);
  });

  test('no requirement set is an answer and fails closed: an ineligible decision is recorded', async () => {
    const r = rig();
    control.requirements = 'none';
    const technician = await activeTechnician();
    await request('POLICY_VERSION_ACTIVATED');
    await r.run(r.worker.eligibilityRecalculationJob);
    expect((await decisions(technician.id)).at(-1)).toMatchObject({
      eligible: false,
      reason_codes: ['NO_ACTIVE_REQUIREMENTS'],
    });
    control.requirements = { codes: ['FIXTURE_CODE'] };
  });

  test.each([
    ['the block state is unknown', { block: 'UNKNOWN' }],
    ['the block state is not answered', { block: 'fails' }],
    ['the requirement set is not answered', { requirements: 'fails' }],
  ] as const)(
    'G-COM-005-62: %s: nothing is recorded, the request stays owed, and the next run decides',
    async (_name, unread) => {
      const r = rig();
      const technician = await activeTechnician();
      await seedCredential(db(), {
        kind: 'LICENSE',
        expiresAt: day(30),
        contractorId: technician.contractorId,
      });
      await request('ELIGIBILITY_BLOCK_CLEARED');
      const before = await pending();
      Object.assign(control, unread);
      try {
        expect((await r.run(r.worker.eligibilityRecalculationJob)).outcome).toBe('partial');
      } finally {
        Object.assign(control, { block: 'CLEAR', requirements: { codes: ['FIXTURE_CODE'] } });
      }
      expect(await decisions(technician.id)).toEqual([]);
      expect(await pending()).toBe(before);
      expect((await r.run(r.worker.eligibilityRecalculationJob)).outcome).toBe('succeeded');
      expect(await decisions(technician.id)).toMatchObject([{ eligible: true }]);
      expect(await pending()).toBe(0);
    },
  );

  test('a stopped run leaves its requests pending, and the next run finishes them', async () => {
    const r = rig();
    await activeTechnician();
    await request('POLICY_VERSION_ACTIVATED');
    const before = await pending();
    expect(before).toBeGreaterThan(0);
    const stopped = await r.run(r.worker.eligibilityRecalculationJob, { aborted: true });
    expect(stopped.outcome).toBe('interrupted');
    expect(await pending()).toBe(before);
    expect((await r.run(r.worker.eligibilityRecalculationJob)).outcome).toBe('succeeded');
    expect(await pending()).toBe(0);
  });

  test('m-2: one evaluation that throws keeps every request pending, the others are still evaluated, and a healthy run finishes', async () => {
    const r = rig();
    const broken = await activeTechnician();
    const fine = await activeTechnician();
    // a database fault for one technician only: its decision insert is refused
    await db().transaction(async (tx) => {
      await tx.query(
        `CREATE FUNCTION supply.test_refuse_decision() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           IF NEW.technician_id = '${broken.id}' THEN RAISE EXCEPTION 'refused for the test'; END IF;
           RETURN NEW;
         END $$`,
      );
      await tx.query(
        `CREATE TRIGGER test_refuse_decision BEFORE INSERT ON supply.eligibility_decisions
         FOR EACH ROW EXECUTE FUNCTION supply.test_refuse_decision()`,
      );
    });
    try {
      await request('POLICY_VERSION_ACTIVATED');
      const before = await pending();
      const result = await r.run(r.worker.eligibilityRecalculationJob);
      expect(result.outcome).toBe('partial');
      expect(result.summary).toMatchObject({ failed: 1 });
      expect(await pending()).toBe(before); // none marked DONE
      // the only escalation that exists until Operations ships (hand-off H-4): a warn line with the counts
      const line = r.sink.records.findLast(
        (record) => record.message === 'eligibility recalculation run',
      );
      expect(line).toMatchObject({ level: 'warn', failed: 1, requests_left_pending: before });
      expect(await decisions(broken.id)).toEqual([]);
      expect(await decisions(fine.id)).toHaveLength(1);
    } finally {
      await db().transaction(async (tx) => {
        await tx.query('DROP TRIGGER test_refuse_decision ON supply.eligibility_decisions');
        await tx.query('DROP FUNCTION supply.test_refuse_decision()');
      });
    }
    const healthy = await r.run(r.worker.eligibilityRecalculationJob);
    expect(healthy.outcome).toBe('succeeded');
    expect(await pending()).toBe(0);
    expect(await decisions(broken.id)).toHaveLength(1);
  });
});
