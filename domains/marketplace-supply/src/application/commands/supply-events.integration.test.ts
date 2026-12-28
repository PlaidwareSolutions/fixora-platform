import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import type { Outbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  newId,
  openTestDatabase,
  testOutbox,
} from '../../infrastructure/repositories/supply.test-support.js';
import { FUTURE, type Rig, buildRig, newOperation } from './application.test-support.js';

/**
 * FIX-SUP-004 AC-01 on PostgreSQL with the real outbox: each event is appended in the transaction of
 * its state change (one row per command, with aggregate, actor and the payload's identifiers); a
 * replay, a refusal and an `unchanged` outcome append nothing; and a failing append rolls the state
 * change back, so a change never exists without its event.
 */

const user = (userId: string) => ({ type: 'user', userId }) as const;
const SENTINEL_LICENSE = 'needle-license-number-SUP4';
const SENTINEL_POLICY = 'needle-policy-number-SUP4';
const SENTINEL_CARRIER = 'Needle Carrier SUP4';
const SENTINEL_NAME = 'Needle Legal Name SUP4 LLC';

describe('FIX-SUP-004: Marketplace Supply events through the outbox', () => {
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
  const staff = newId();
  const admin = newId();

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    rig = buildRig(
      db(),
      createMemoryObjectStore({ now: () => new Date('2026-11-08T12:00:00.000Z') }),
    );
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  /** The types of the outbox rows of an aggregate, sorted (rows of one transaction are not ordered). */
  async function typesOf(aggregateId: string): Promise<string[]> {
    const rows = await readOutboxEvents(db(), { aggregateId });
    return rows.map((row) => row.event_type.replace('fixora.marketplace_supply.', '')).sort();
  }

  async function createContractorId(
    rigUnderTest: Rig = r(),
    name = SENTINEL_NAME,
  ): Promise<string> {
    const made = await rigUnderTest.run((tx) =>
      rigUnderTest.app.commands.createContractor(tx, {
        actor: user(staff),
        operationId: newOperation(),
        body: { legal_name: name },
      }),
    );
    return made.data.id;
  }

  async function invite(contractorId: string) {
    const made = await r().run((tx) =>
      r().app.commands.inviteTechnician(tx, {
        actor: user(admin),
        operationId: newOperation(),
        contractorId,
        body: undefined,
      }),
    );
    return r().app.queries.getTechnician(made.data.id);
  }

  test('contractor, invitation, claim and the zones, availability and insurance events', async () => {
    const contractorId = await createContractorId();
    expect(await typesOf(contractorId)).toEqual(['contractor_created']);
    const [created] = await readOutboxEvents(db(), { aggregateId: contractorId });
    expect(created).toMatchObject({
      aggregate_type: 'Contractor',
      actor_type: 'user',
      actor_id: staff,
      market_id: null,
      payload_json: { contractor_id: contractorId, contractor_version: 1 },
    });

    const technician = await invite(contractorId);
    expect(await typesOf(technician.id)).toEqual(['technician_invited']);
    const userId = newId();
    const claimed = await r().run((tx) =>
      r().app.commands.createTechnicianProfile(tx, {
        actor: user(userId),
        operationId: newOperation(),
        technicianId: technician.id,
        body: { expected_version: technician.version },
      }),
    );
    expect(await typesOf(technician.id)).toEqual(['technician_created', 'technician_invited']);
    const claim = (await readOutboxEvents(db(), { aggregateId: technician.id })).find((row) =>
      row.event_type.endsWith('technician_created'),
    );
    expect(claim?.payload_json).toEqual({
      technician_id: technician.id,
      contractor_id: contractorId,
      user_id: userId,
      status: 'PROFILE_STARTED',
      technician_version: claimed.data.version,
    });

    // availability: a count, never the windows (supply intent, invariant 5)
    const windows = [
      { starts_at: '2026-12-01T09:00:00Z', ends_at: '2026-12-01T17:00:00Z' },
      { starts_at: '2026-12-02T09:00:00Z', ends_at: '2026-12-02T17:00:00Z' },
    ];
    await r().run((tx) =>
      r().app.commands.setTechnicianAvailability(tx, {
        actor: user(admin),
        operationId: newOperation(),
        technicianId: technician.id,
        body: {
          expected_version: claimed.data.version,
          windows,
          reason_code: 'TECHNICIAN_REQUEST',
        },
      }),
    );
    const availability = (await readOutboxEvents(db(), { aggregateId: technician.id })).find(
      (row) => row.event_type.endsWith('availability_changed'),
    );
    expect(availability?.payload_json).toMatchObject({
      window_count: 2,
      technician_id: technician.id,
    });
    expect(JSON.stringify(availability?.payload_json)).not.toContain('2026-12-01');

    // zones: aggregate is the contractor, whichever scope changed
    const regionId = newId();
    const zones = await r().app.queries.getServiceZones({ contractorId });
    await r().run((tx) =>
      r().app.commands.setServiceZones(tx, {
        actor: user(admin),
        operationId: newOperation(),
        scope: { contractorId },
        confirmedRegionIds: [regionId],
        body: { expected_version: zones.version, zones: [{ service_region_id: regionId }] },
      }),
    );
    expect(await typesOf(contractorId)).toEqual(['contractor_created', 'service_zone_changed']);

    // insurance: CREDENTIAL_SUBMITTED and INSURANCE_RECORDED, with neither the carrier nor the number
    const insurance = await r().run((tx) =>
      r().app.commands.recordInsurance(tx, {
        actor: user(admin),
        operationId: newOperation(),
        holder: { contractorId },
        body: {
          credential_code: 'FIXTURE_INSURANCE',
          expires_at: FUTURE,
          carrier_name: SENTINEL_CARRIER,
          policy_number: SENTINEL_POLICY,
          effective_at: '2026-11-01T00:00:00Z',
        },
      }),
    );
    expect(await typesOf(insurance.data.id)).toEqual([
      'credential_submitted',
      'insurance_recorded',
    ]);
    const everything = JSON.stringify(
      await readOutboxEvents(db(), { aggregateId: insurance.data.id }),
    );
    expect(everything).not.toContain(SENTINEL_POLICY);
    expect(everything).not.toContain(SENTINEL_CARRIER);
    const contractorEvents = JSON.stringify(
      await readOutboxEvents(db(), { aggregateId: contractorId }),
    );
    expect(contractorEvents).not.toContain(SENTINEL_NAME);
  });

  test('credential events, a verified and a rejected one, and the technician decisions through to suspended', async () => {
    const contractorId = await createContractorId();
    const technician = await invite(contractorId);
    const userId = newId();
    const c = r().app.commands;
    let version = technician.version;
    const next = async (
      run: (v: number) => Promise<{ data: { version: number } }>,
    ): Promise<void> => {
      version = (await run(version)).data.version;
    };
    const base = { technicianId: technician.id };
    await next((v) =>
      r().run((tx) =>
        c.createTechnicianProfile(tx, {
          ...base,
          operationId: newOperation(),
          actor: user(userId),
          body: { expected_version: v },
        }),
      ),
    );
    await next((v) =>
      r().run((tx) =>
        c.submitTechnicianProfile(tx, {
          ...base,
          operationId: newOperation(),
          actor: user(userId),
          body: { expected_version: v },
        }),
      ),
    );
    for (const step of ['identity', 'documents'] as const) {
      await next((v) =>
        r().run((tx) =>
          c.confirmOnboardingStep(tx, {
            ...base,
            operationId: newOperation(),
            actor: user(staff),
            step,
            body: { expected_version: v },
          }),
        ),
      );
    }
    await next((v) =>
      r().run((tx) =>
        c.confirmPaymentReadiness(tx, {
          ...base,
          operationId: newOperation(),
          actor: user(staff),
          body: { expected_version: v, reason_code: 'PAYEE_DETAILS_VERIFIED' },
        }),
      ),
    );
    for (const step of ['training', 'sandbox'] as const) {
      await next((v) =>
        r().run((tx) =>
          c.confirmOnboardingStep(tx, {
            ...base,
            operationId: newOperation(),
            actor: user(staff),
            step,
            body: { expected_version: v },
          }),
        ),
      );
    }
    // refused approval (the contractor's own scope): nothing is appended, nothing changes
    const before = await typesOf(technician.id);
    r().control.scope = [contractorId];
    expect(
      (
        await appRejection(
          r().run((tx) =>
            c.approveTechnician(tx, {
              ...base,
              operationId: newOperation(),
              actor: user(staff),
              body: { expected_version: version },
            }),
          ),
        )
      ).code,
    ).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
    r().control.scope = [];
    expect(await typesOf(technician.id)).toEqual(before);

    const approveOperation = newOperation();
    const approveBody = { ...base, operationId: approveOperation, actor: user(staff) };
    const approved = await r().run((tx) =>
      c.approveTechnician(tx, { ...approveBody, body: { expected_version: version } }),
    );
    version = approved.data.version;
    // a replay of the committed operation id appends nothing
    await r().run((tx) =>
      c.approveTechnician(tx, { ...approveBody, body: { expected_version: version - 1 } }),
    );
    const approvals = (await readOutboxEvents(db(), { aggregateId: technician.id })).filter((row) =>
      row.event_type.endsWith('technician_approved'),
    );
    expect(approvals).toHaveLength(1);
    expect(approvals[0]?.payload_json).toMatchObject({
      status: 'APPROVED',
      technician_version: approved.data.version,
      policy_name: 'supply.onboarding.approval.staff-attestation',
    });

    // a licence: submitted, verified (event), and a second one rejected (event with the reason code)
    const submit = async () =>
      (
        await r().run((tx) =>
          c.submitCredential(tx, {
            actor: user(admin),
            operationId: newOperation(),
            holder: { technicianId: technician.id },
            body: {
              credential_code: 'FIXTURE_LICENSE',
              kind: 'LICENSE',
              expires_at: FUTURE,
              license: {
                license_number: SENTINEL_LICENSE,
                issuing_authority: 'Fixture Board',
                jurisdiction: 'US-TX',
              },
            },
          }),
        )
      ).data;
    const first = await submit();
    const upload = await r().run((tx) =>
      c.requestCredentialEvidenceUpload(tx, {
        actor: user(admin),
        operationId: newOperation(),
        credentialId: first.id,
        body: { content_type: 'application/pdf', size_bytes: 1000 },
      }),
    );
    const key = r().store.issued().at(-1)?.key;
    if (key === undefined) throw new Error('no link was issued');
    r().store.put(key, { contentType: 'application/pdf', sizeBytes: 1000 });
    await r().run((tx) =>
      c.confirmCredentialEvidenceUpload(tx, {
        actor: user(admin),
        operationId: newOperation(),
        credentialId: first.id,
        evidenceId: upload.data.evidence_id,
        body: undefined,
      }),
    );
    const started = await r().run((tx) =>
      c.startCredentialVerification(tx, {
        actor: user(staff),
        operationId: newOperation(),
        credentialId: first.id,
        body: { expected_version: first.version },
      }),
    );
    expect(await typesOf(first.id)).toEqual(['credential_submitted']);
    const verified = await r().run((tx) =>
      c.verifyCredential(tx, {
        actor: user(staff),
        operationId: newOperation(),
        credentialId: first.id,
        body: { expected_version: started.data.version },
      }),
    );
    expect(await typesOf(first.id)).toEqual(['credential_submitted', 'credential_verified']);
    const verifiedEvent = (await readOutboxEvents(db(), { aggregateId: first.id })).find((row) =>
      row.event_type.endsWith('credential_verified'),
    );
    expect(verifiedEvent).toMatchObject({
      aggregate_type: 'Credential',
      actor_id: staff,
      payload_json: {
        credential_id: first.id,
        technician_id: technician.id,
        kind: 'LICENSE',
        status: 'VERIFIED',
        credential_version: verified.data.version,
      },
    });
    const second = await submit();
    const startedSecond = await r().run((tx) =>
      c.startCredentialVerification(tx, {
        actor: user(staff),
        operationId: newOperation(),
        credentialId: second.id,
        body: { expected_version: second.version },
      }),
    );
    await r().run((tx) =>
      c.rejectCredential(tx, {
        actor: user(staff),
        operationId: newOperation(),
        credentialId: second.id,
        body: { expected_version: startedSecond.data.version, reason_code: 'DOCUMENT_UNREADABLE' },
      }),
    );
    const rejected = (await readOutboxEvents(db(), { aggregateId: second.id })).find((row) =>
      row.event_type.endsWith('credential_rejected'),
    );
    expect(rejected?.payload_json).toMatchObject({
      status: 'REJECTED',
      reason_code: 'DOCUMENT_UNREADABLE',
    });
    const credentialText = JSON.stringify([
      ...(await readOutboxEvents(db(), { aggregateId: first.id })),
      ...(await readOutboxEvents(db(), { aggregateId: second.id })),
    ]);
    expect(credentialText).not.toContain(SENTINEL_LICENSE);

    // activation, then a suspension with its reason code
    const zones = await r().app.queries.getServiceZones({ contractorId });
    const regionId = newId();
    await r().run((tx) =>
      c.setServiceZones(tx, {
        actor: user(admin),
        operationId: newOperation(),
        scope: { contractorId },
        confirmedRegionIds: [regionId],
        body: { expected_version: zones.version, zones: [{ service_region_id: regionId }] },
      }),
    );
    r().control.requirements = { codes: ['FIXTURE_LICENSE'] };
    const activated = await r().run((tx) =>
      c.activateTechnician(tx, {
        ...base,
        operationId: newOperation(),
        actor: user(staff),
        body: { expected_version: approved.data.version },
      }),
    );
    r().control.requirements = 'none';
    const suspended = await r().run((tx) =>
      c.suspendTechnician(tx, {
        ...base,
        operationId: newOperation(),
        actor: user(staff),
        body: { expected_version: activated.data.version, reason_code: 'CREDENTIAL_EXPIRED' },
      }),
    );
    const decisions = await readOutboxEvents(db(), { aggregateId: technician.id });
    const find = (suffix: string) => decisions.find((row) => row.event_type.endsWith(suffix));
    expect(find('technician_activated')?.payload_json).toMatchObject({
      status: 'ACTIVE',
      policy_name: 'supply.eligibility.fixture',
      policy_version: 2,
    });
    expect(find('technician_suspended')?.payload_json).toEqual({
      technician_id: technician.id,
      contractor_id: contractorId,
      previous_status: 'ACTIVE',
      status: 'SUSPENDED',
      reason_code: 'CREDENTIAL_EXPIRED',
      technician_version: suspended.data.version,
    });
    // every row names a correlation id and carries the producer
    for (const row of decisions) {
      expect(row.correlation_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(row.metadata_json).toMatchObject({ producer: 'marketplace-supply' });
    }
  });

  test('an unchanged create appends nothing; a failing append rolls the state change back', async () => {
    const operation = newOperation();
    const body = { legal_name: 'Fixture Replay LLC' };
    const create = () =>
      r().run((tx) =>
        r().app.commands.createContractor(tx, { actor: user(staff), operationId: operation, body }),
      );
    expect((await create()).outcome).toBe('created');
    expect((await create()).outcome).toBe('unchanged');
    expect(await typesOf(operation)).toEqual(['contractor_created']);

    // an outbox that refuses CONTRACTOR_CREATED and TECHNICIAN_INVITED: the change must not survive
    const real = testOutbox();
    const refusing: Outbox = {
      append: (tx, event) =>
        event.event_type.endsWith('contractor_created') ||
        event.event_type.endsWith('technician_invited')
          ? Promise.reject(new Error('the outbox refused the event'))
          : real.append(tx, event),
    };
    const faulty = buildRig(
      db(),
      createMemoryObjectStore({ now: () => new Date('2026-11-08T12:00:00.000Z') }),
      { outbox: refusing },
    );
    const refusedId = newOperation();
    await expect(
      faulty.run((tx) =>
        faulty.app.commands.createContractor(tx, {
          actor: user(staff),
          operationId: refusedId,
          body: { legal_name: 'Fixture Refused LLC' },
        }),
      ),
    ).rejects.toThrow('the outbox refused the event');
    expect(await typesOf(refusedId)).toEqual([]);
    expect(
      (
        await db().transaction((tx) =>
          tx.query('SELECT 1 FROM supply.contractors WHERE id = $1', [refusedId]),
        )
      ).rows,
    ).toEqual([]);
    expect(faulty.audits).toEqual([]);

    // the same for a transition: the invited technician stays INVITED and the operation id is not kept
    const contractorId = await createContractorId();
    const technician = await invite(contractorId);
    const claimId = newOperation();
    const claimBody = {
      actor: user(newId()),
      operationId: claimId,
      technicianId: technician.id,
      body: { expected_version: technician.version },
    };
    const refusingClaim: Outbox = {
      append: (tx, event) =>
        event.event_type.endsWith('technician_created')
          ? Promise.reject(new Error('the outbox refused the event'))
          : real.append(tx, event),
    };
    const faultyClaim = buildRig(
      db(),
      createMemoryObjectStore({ now: () => new Date('2026-11-08T12:00:00.000Z') }),
      { outbox: refusingClaim },
    );
    await expect(
      faultyClaim.run((tx) => faultyClaim.app.commands.createTechnicianProfile(tx, claimBody)),
    ).rejects.toThrow('the outbox refused the event');
    const after = await r().app.queries.getTechnician(technician.id);
    expect(after.status).toBe('INVITED');
    expect(after.version).toBe(technician.version);
    expect(
      (
        await db().transaction((tx) =>
          tx.query('SELECT 1 FROM supply.aggregate_operations WHERE operation_id = $1', [claimId]),
        )
      ).rows,
    ).toEqual([]);
    expect(await typesOf(technician.id)).toEqual(['technician_invited']);
  });

  test('M-1: a credential code equal to the licence or policy number of the same body is refused, and nothing is written', async () => {
    const contractorId = await createContractorId();
    const technician = await invite(contractorId);
    const submit = (code: string, number: string) =>
      r().run((tx) =>
        r().app.commands.submitCredential(tx, {
          actor: user(admin),
          operationId: newOperation(),
          holder: { technicianId: technician.id },
          body: {
            credential_code: code,
            kind: 'LICENSE',
            expires_at: FUTURE,
            license: {
              license_number: number,
              issuing_authority: 'Fixture Board',
              jurisdiction: 'US-TX',
            },
          },
        }),
      );
    // no formatting hides it: case, spaces, dashes, underscores, dots and slashes
    for (const [code, number] of [
      ['TX1234567', 'tx-1234567'],
      ['TX_1234567', 'TX 1234567'],
      ['TX1234567', 'TX.1234567'],
      ['TX1234567', 'TX/1234567'],
    ] as const) {
      const error = await appRejection(submit(code, number));
      expect(error.code).toBe('SUPPLY_CREDENTIAL_CODE_IS_NUMBER');
      expect(JSON.stringify(error)).not.toContain(number);
    }
    const insurance = await appRejection(
      r().run((tx) =>
        r().app.commands.recordInsurance(tx, {
          actor: user(admin),
          operationId: newOperation(),
          holder: { contractorId },
          body: {
            credential_code: 'POL123456',
            expires_at: FUTURE,
            carrier_name: SENTINEL_CARRIER,
            policy_number: 'pol-123456',
            effective_at: '2026-11-01T00:00:00Z',
          },
        }),
      ),
    );
    expect(insurance.code).toBe('SUPPLY_CREDENTIAL_CODE_IS_NUMBER');
    const written = await db().transaction((tx) =>
      tx.query('SELECT 1 FROM supply.credentials WHERE contractor_id = $1', [contractorId]),
    );
    expect(written.rows).toEqual([]);
    // a distinct code passes
    expect((await submit('FIXTURE_LICENSE', 'needle-license-number-M1')).outcome).toBe('created');
  });
});
