import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type TechnicianView, refusingBackgroundCheckPort } from '../../contracts/application.js';
import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { FUTURE, type Rig, buildRig, newOperation } from './application.test-support.js';

/**
 * FIX-SUP-002 on PostgreSQL: the command layer end to end with programmable ports. Every refusal is
 * followed by a check that the row, the version, the operation id and the audit rows are as they
 * were (nothing written), and every command is repeated with its operation id (AC "retried command").
 */

const user = (userId: string) => ({ type: 'user', userId }) as const;

describe('FIX-SUP-002: the Supply commands and queries', () => {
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
    rig = buildRig(
      db(),
      createMemoryObjectStore({ now: () => new Date('2026-11-08T12:00:00.000Z') }),
    );
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });
  beforeEach(() => {
    const c = r().control;
    c.scope = [];
    c.gate = 'allow';
    c.requirements = 'none';
    c.block = 'CLEAR';
    c.area = 'COVERED';
  });

  /** A zone naming a region the route confirmed, so the service-area port is asked. */
  async function coverContractor(contractorId: string): Promise<void> {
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
  }

  const staff = newId();
  const admin = newId();
  const person = newId();

  async function contractor(): Promise<string> {
    const made = await r().run((tx) =>
      r().app.commands.createContractor(tx, {
        actor: user(staff),
        operationId: newOperation(),
        body: { legal_name: 'Fixture Heating LLC' },
      }),
    );
    return made.data.id;
  }

  async function invited(contractorId: string): Promise<TechnicianView> {
    const made = await r().run((tx) =>
      r().app.commands.inviteTechnician(tx, {
        actor: user(admin),
        operationId: newOperation(),
        contractorId,
        body: undefined,
      }),
    );
    return await r().app.queries.getTechnician(made.data.id);
  }

  type Step =
    | 'profile'
    | 'submit'
    | 'identity'
    | 'documents'
    | 'payment'
    | 'training'
    | 'sandbox'
    | 'approve';
  const ORDER: readonly Step[] = [
    'profile',
    'submit',
    'identity',
    'documents',
    'payment',
    'training',
    'sandbox',
    'approve',
  ];

  async function step(
    technician: TechnicianView,
    which: Step,
    userId: string,
    operationId = newOperation(),
  ): Promise<TechnicianView> {
    const base = { operationId, technicianId: technician.id };
    const body = { expected_version: technician.version };
    const c = r().app.commands;
    const result = await r().run((tx) => {
      switch (which) {
        case 'profile':
          return c.createTechnicianProfile(tx, { ...base, actor: user(userId), body });
        case 'submit':
          return c.submitTechnicianProfile(tx, { ...base, actor: user(userId), body });
        case 'identity':
        case 'documents':
        case 'training':
        case 'sandbox':
          return c.confirmOnboardingStep(tx, {
            ...base,
            actor: user(staff),
            step: which,
            body,
          });
        case 'payment':
          return c.confirmPaymentReadiness(tx, {
            ...base,
            actor: user(staff),
            body: { ...body, reason_code: 'PAYEE_DETAILS_VERIFIED' },
          });
        case 'approve':
          return c.approveTechnician(tx, { ...base, actor: user(staff), body });
      }
    });
    return result.data;
  }

  /** A technician walked through `until` (inclusive), the way the routes do it. */
  async function walk(until: Step | 'invited'): Promise<{
    contractorId: string;
    technician: TechnicianView;
    userId: string;
  }> {
    const contractorId = await contractor();
    const userId = newId();
    let technician = await invited(contractorId);
    if (until === 'invited') return { contractorId, technician, userId };
    for (const which of ORDER) {
      technician = await step(technician, which, userId);
      if (which === until) break;
    }
    return { contractorId, technician, userId };
  }

  /** The committed audit rows of a resource (a refused command's transaction rolled its rows back). */
  function auditRows(resourceId: string) {
    return r().audits.filter((row) => row.resourceId === resourceId);
  }

  async function snapshot(technicianId: string) {
    const aggregate = await db().transaction(async (tx) => {
      const { rows } = await tx.query<{ status: string; version: number }>(
        'SELECT status, version FROM supply.technicians WHERE id = $1',
        [technicianId],
      );
      const ops = await tx.query<{ n: string }>(
        'SELECT count(*) AS n FROM supply.aggregate_operations WHERE aggregate_id = $1',
        [technicianId],
      );
      return { row: rows[0], ops: Number(ops.rows[0]?.n) };
    });
    return { ...aggregate, audit: auditRows(technicianId).length };
  }

  test('the whole onboarding path, through to ACTIVE, with every audit row (AC: every command exists)', async () => {
    const { contractorId, technician, userId } = await walk('approve');
    expect(technician.status).toBe('APPROVED');
    expect(technician.service_profile_approved).toBe(true);

    // a verified licence, held by the technician, with a confirmed upload
    const staffScope = r().control;
    staffScope.scope = []; // the staff member acts for nobody
    const submitted = await r().run((tx) =>
      r().app.commands.submitCredential(tx, {
        actor: user(admin),
        operationId: newOperation(),
        holder: { technicianId: technician.id },
        body: {
          credential_code: 'FIXTURE_LICENSE',
          kind: 'LICENSE',
          expires_at: FUTURE,
          license: {
            license_number: 'needle-license-778',
            issuing_authority: 'needle-authority-778',
            jurisdiction: 'US-NDL',
          },
        },
      }),
    );
    const credentialId = submitted.data.id;
    const upload = await r().run((tx) =>
      r().app.commands.requestCredentialEvidenceUpload(tx, {
        actor: user(admin),
        operationId: newOperation(),
        credentialId,
        body: { content_type: 'application/pdf', size_bytes: 1000 },
      }),
    );
    expect(upload.data.method).toBe('PUT');
    const key = r().store.issued()[0]?.key;
    if (key === undefined) throw new Error('no link was issued');
    expect(key).toBe(`technicians/${technician.id}/credentials/${upload.data.evidence_id}`);
    r().store.put(key, { contentType: 'application/pdf', sizeBytes: 1000 });
    const confirmed = await r().run((tx) =>
      r().app.commands.confirmCredentialEvidenceUpload(tx, {
        actor: user(admin),
        operationId: newOperation(),
        credentialId,
        evidenceId: upload.data.evidence_id,
        body: undefined,
      }),
    );
    expect(confirmed.data.verified).toBe(true);
    let credential = submitted.data;
    credential = (
      await r().run((tx) =>
        r().app.commands.startCredentialVerification(tx, {
          actor: user(staff),
          operationId: newOperation(),
          credentialId,
          body: { expected_version: credential.version },
        }),
      )
    ).data;
    expect(credential.status).toBe('VERIFYING');
    // invariant 4 on a credential: the contractor's own scope, and an unknown scope, refuse and write nothing
    const verifyAs = (version: number, alsoDecidedBy: readonly string[] = []) =>
      r().run((tx) =>
        r().app.commands.verifyCredential(tx, {
          actor: user(staff),
          operationId: newOperation(),
          credentialId,
          body: { expected_version: version },
          alsoDecidedBy,
        }),
      );
    const beforeVerify = await r().app.queries.getCredentialStatus(credentialId);
    r().control.scope = [contractorId];
    expect((await appRejection(verifyAs(credential.version))).code).toBe(
      'SUPPLY_SELF_APPROVAL_REFUSED',
    );
    r().control.scope = 'reject';
    expect((await appRejection(verifyAs(credential.version))).code).toBe(
      'SUPPLY_DECIDER_SCOPE_UNKNOWN',
    );
    r().control.scope = [];
    // G-OPS-006-4: nor may the technician have proposed or approved either decision
    const own = userId;
    expect((await appRejection(verifyAs(credential.version, [own]))).code).toBe(
      'SUPPLY_SELF_APPROVAL_REFUSED',
    );
    const rejected = r().run((tx) =>
      r().app.commands.rejectCredential(tx, {
        actor: user(staff),
        operationId: newOperation(),
        credentialId,
        body: { expected_version: credential.version, reason_code: 'DOCUMENT_UNREADABLE' },
        alsoDecidedBy: [own],
      }),
    );
    expect((await appRejection(rejected)).code).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
    expect(await r().app.queries.getCredentialStatus(credentialId)).toEqual(beforeVerify);
    credential = (
      await r().run((tx) =>
        r().app.commands.verifyCredential(tx, {
          actor: user(staff),
          operationId: newOperation(),
          credentialId,
          body: { expected_version: credential.version },
        }),
      )
    ).data;
    expect(credential.status).toBe('VERIFIED');

    await coverContractor(contractorId);
    // eligibility needs a requirement set (OD-W3-02): none, so nobody is eligible
    expect((await r().app.queries.getTechnicianEligibility(technician.id)).reason_codes).toContain(
      'NO_ACTIVE_REQUIREMENTS',
    );
    r().control.requirements = { codes: ['FIXTURE_LICENSE'] };
    const eligibility = await r().app.queries.getTechnicianEligibility(technician.id);
    expect(eligibility.eligible).toBe(false); // approved, not yet active
    expect(eligibility.reason_codes).toEqual(['TECHNICIAN_NOT_ACTIVE']);
    const active = await r().run((tx) =>
      r().app.commands.activateTechnician(tx, {
        actor: user(staff),
        operationId: newOperation(),
        technicianId: technician.id,
        body: { expected_version: technician.version },
      }),
    );
    expect(active.data.status).toBe('ACTIVE');
    expect((await r().app.queries.getTechnicianEligibility(technician.id)).eligible).toBe(true);

    const actions = auditRows(technician.id).map((row) => row.action);
    expect(actions).toEqual([
      'technician.invite',
      'technician.profile-start',
      'technician.profile-submit',
      'technician.step-confirm',
      'technician.step-confirm',
      'technician.payment-readiness-confirm',
      'technician.step-confirm',
      'technician.step-confirm',
      'technician.approve',
      'technician.activate',
    ]);
    // restricted data never reaches an audit row or a log line
    const everything = JSON.stringify([
      ...auditRows(technician.id),
      ...auditRows(credentialId),
      r().sink.records,
    ]);
    expect(everything).not.toMatch(/needle-license-778|needle-authority-778|US-NDL/);
    // the typed licence detail is the reviewer's evidence read only (OD-SUP-007-01): every other
    // Supply read of this credential withholds each field, value and name
    const otherReads = JSON.stringify([
      submitted.data,
      await r().app.queries.getCredentialStatus(credentialId),
      await r().app.queries.listTechnicianCredentials(technician.id),
      await r().app.queries.listContractorCredentials(contractorId),
      await r().app.queries.getMyCredentialStatus(technician.id, userId),
    ]);
    expect(otherReads).toContain(credentialId);
    expect(otherReads).not.toMatch(
      /needle-license-778|needle-authority-778|US-NDL|license_number|issuing_authority|jurisdiction|typed_detail/,
    );
    // no event payload of the credential, the technician or the company carries a value or a name
    const events = [
      ...(await readOutboxEvents(db(), { aggregateId: credentialId })),
      ...(await readOutboxEvents(db(), { aggregateId: technician.id })),
      ...(await readOutboxEvents(db(), { aggregateId: contractorId })),
    ];
    expect(events.map((event) => event.aggregate_id)).toContain(credentialId);
    expect(
      JSON.stringify(events.map((event) => [event.payload_json, event.metadata_json])),
    ).not.toMatch(
      /needle-license-778|needle-authority-778|US-NDL|license_number|issuing_authority|jurisdiction|typed_detail/,
    );
    // a person's id is the audit actor, but no log line carries it
    expect(JSON.stringify(r().sink.records)).not.toContain(userId);
    expect(auditRows(credentialId).map((row) => row.action)[0]).toBe('credential.submit');
    expect(contractorId).toBeDefined();
    r().control.requirements = 'none';
  });

  test('a replayed command returns the prior result and changes nothing (AC: retried command)', async () => {
    const contractorId = await contractor();
    const inviteOperation = newOperation();
    const inviteInput = {
      actor: user(admin),
      operationId: inviteOperation,
      contractorId,
      body: undefined,
    };
    const first = await r().run((tx) => r().app.commands.inviteTechnician(tx, inviteInput));
    const second = await r().run((tx) => r().app.commands.inviteTechnician(tx, inviteInput));
    expect(first.outcome).toBe('created');
    expect(second.outcome).toBe('unchanged');
    expect(second.data).toEqual(first.data);
    expect('user_id' in second.data).toBe(false);

    const start = newOperation();
    const technician = await r().app.queries.getTechnician(first.data.id);
    const a = await step(technician, 'profile', person, start);
    const b = await step(technician, 'profile', person, start); // stale version, same operation id
    expect(b).toEqual(a);
    expect('user_id' in b).toBe(false);
    const confirmOp = newOperation();
    const identityResult = await step(a, 'submit', person);
    const c1 = await step(identityResult, 'identity', person, confirmOp);
    const c2 = await step(identityResult, 'identity', person, confirmOp);
    expect(c2.version).toBe(c1.version);
    expect(r().control.calls.gate).toBeGreaterThan(0);
    // an operation id used for another command is refused
    const mismatch = await appRejection(step(c1, 'documents', person, confirmOp));
    expect(mismatch.code).toBe('SUPPLY_IDEMPOTENCY_MISMATCH');
    // replace commands: skills and availability and zones
    const skillsOp = newOperation();
    const trade = await r().run(async (tx) =>
      (
        await import('../../infrastructure/repositories/reference-repository.js')
      ).referenceRepository.createTrade(tx, {
        tradeCode: `T${newId().slice(0, 8).toUpperCase().replace(/-/g, 'X')}`,
      }),
    );
    const skill = await r().run(async (tx) =>
      (
        await import('../../infrastructure/repositories/reference-repository.js')
      ).referenceRepository.createSkill(tx, { tradeId: trade.id, skillCode: 'FIXTURE_SKILL' }),
    );
    const skillsInput = {
      actor: user(admin),
      operationId: skillsOp,
      technicianId: technician.id,
      body: { expected_version: c1.version, skill_ids: [skill.id] },
    };
    const s1 = await r().run((tx) => r().app.commands.assignTechnicianSkills(tx, skillsInput));
    const s2 = await r().run((tx) => r().app.commands.assignTechnicianSkills(tx, skillsInput));
    expect(s1.outcome).toBe('changed');
    expect(s2.outcome).toBe('unchanged');
    expect(s2.data.version).toBe(s1.data.version);
    expect((await r().app.queries.getTechnicianSkills(technician.id)).skill_ids).toEqual([
      skill.id,
    ]);
    const availabilityOp = newOperation();
    const availabilityInput = {
      actor: user(admin),
      operationId: availabilityOp,
      technicianId: technician.id,
      body: {
        expected_version: s1.data.version,
        windows: [{ starts_at: '2026-12-01T09:00:00Z', ends_at: '2026-12-01T17:00:00Z' }],
        reason_code: 'TECHNICIAN_REQUEST',
      },
    };
    const v1 = await r().run((tx) =>
      r().app.commands.setTechnicianAvailability(tx, availabilityInput),
    );
    const v2 = await r().run((tx) =>
      r().app.commands.setTechnicianAvailability(tx, availabilityInput),
    );
    expect([v1.outcome, v2.outcome]).toEqual(['changed', 'unchanged']);
    expect((await r().app.queries.getAvailability(technician.id)).windows).toHaveLength(1);
    // zones: an unconfirmed region and an unknown trade are 4xx before any write
    const zoneBase = {
      actor: user(admin),
      scope: { contractorId },
      confirmedRegionIds: [] as string[],
    };
    const regionId = newId();
    const zonesBody = (version: number, tradeId: string | null = null) => ({
      expected_version: version,
      zones: [{ service_region_id: regionId, trade_id: tradeId, postal_code: '77001' }],
    });
    const contractorVersion = (await r().app.queries.getServiceZones({ contractorId })).version;
    const unknownRegion = await appRejection(
      r().run((tx) =>
        r().app.commands.setServiceZones(tx, {
          ...zoneBase,
          operationId: newOperation(),
          body: zonesBody(contractorVersion),
        }),
      ),
    );
    expect(unknownRegion.code).toBe('SUPPLY_REFERENCE_UNKNOWN');
    const unknownTrade = await appRejection(
      r().run((tx) =>
        r().app.commands.setServiceZones(tx, {
          ...zoneBase,
          confirmedRegionIds: [regionId],
          operationId: newOperation(),
          body: zonesBody(contractorVersion, newId()),
        }),
      ),
    );
    expect(unknownTrade.code).toBe('SUPPLY_REFERENCE_UNKNOWN');
    const zoneOp = newOperation();
    const zoneInput = {
      ...zoneBase,
      confirmedRegionIds: [regionId],
      operationId: zoneOp,
      body: zonesBody(contractorVersion, trade.id),
    };
    const z1 = await r().run((tx) => r().app.commands.setServiceZones(tx, zoneInput));
    const z2 = await r().run((tx) => r().app.commands.setServiceZones(tx, zoneInput));
    expect([z1.outcome, z2.outcome]).toEqual(['changed', 'unchanged']);
    expect(z2.data.version).toBe(z1.data.version);
    expect(z1.data.zones).toHaveLength(1);
  });

  test('a stale version is refused before any port is asked (section 7 order)', async () => {
    const { technician } = await walk('submit'); // IDENTITY_PENDING
    const before = await snapshot(technician.id);
    const calls = { ...r().control.calls };
    const stale = await appRejection(
      step({ ...technician, version: technician.version + 5 }, 'identity', staff),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    // a pair the table does not hold is refused before a policy is asked either
    const wrongState = await appRejection(step(technician, 'training', staff));
    expect(wrongState.code).toBe('SUPPLY_INVALID_STATE_TRANSITION');
    expect(r().control.calls).toEqual(calls);
    expect(await snapshot(technician.id)).toEqual(before);
  });

  test('every policy-gated step fails closed when the policy cannot answer, and writes nothing', async () => {
    const { technician } = await walk('submit'); // IDENTITY_PENDING
    const before = await snapshot(technician.id);
    const cases: readonly [
      typeof r extends never
        ? never
        : 'reject' | 'wrong-policy' | 'bad-version' | 'review' | 'deny',
      string,
    ][] = [
      ['reject', 'SUPPLY_STEP_GATE_UNDETERMINED'],
      ['wrong-policy', 'SUPPLY_STEP_GATE_UNDETERMINED'],
      ['bad-version', 'SUPPLY_STEP_GATE_UNDETERMINED'],
      ['review', 'SUPPLY_STEP_GATE_UNDETERMINED'],
      ['deny', 'SUPPLY_STEP_GATE_NOT_SATISFIED'],
    ];
    for (const [gate, code] of cases) {
      r().control.gate = gate;
      const refused = await appRejection(step(technician, 'identity', staff));
      expect(refused.code, gate).toBe(code);
      if (code === 'SUPPLY_STEP_GATE_UNDETERMINED') {
        expect(refused.details).toEqual({ ops_review: true });
      }
      expect(await snapshot(technician.id), gate).toEqual(before);
    }
    r().control.gate = 'allow';
    const done = await step(technician, 'identity', staff);
    expect(done.status).toBe('DOCUMENTS_PENDING');
  });

  test('an unknown decider scope refuses, and so does a decider of the contractor (invariant 4)', async () => {
    const { contractorId, technician } = await walk('sandbox');
    const before = await snapshot(technician.id);
    r().control.scope = 'reject';
    const unknown = await appRejection(step(technician, 'approve', staff));
    expect(unknown.code).toBe('SUPPLY_DECIDER_SCOPE_UNKNOWN');
    r().control.scope = [contractorId];
    const own = await appRejection(step(technician, 'approve', staff));
    expect(own.code).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
    r().control.scope = [newId()]; // another contractor's administrator is not refused by G-3 (permission is the positive check)
    expect(await snapshot(technician.id)).toEqual(before);
    const approved = await step(technician, 'approve', staff);
    expect(approved.status).toBe('APPROVED');
    expect(approved.service_profile_approved).toBe(true);
    r().control.scope = [];
  });

  test('activation refuses on any unknown input and without an approved profile, writing nothing', async () => {
    const { contractorId, technician } = await walk('approve');
    await coverContractor(contractorId);
    const before = await snapshot(technician.id);
    const activate = (version = technician.version) =>
      r().run((tx) =>
        r().app.commands.activateTechnician(tx, {
          actor: user(staff),
          operationId: newOperation(),
          technicianId: technician.id,
          body: { expected_version: version },
        }),
      );
    const cases: readonly [() => void, string][] = [
      [() => undefined, 'NO_ACTIVE_REQUIREMENTS'],
      [() => (r().control.requirements = 'reject'), 'NO_ACTIVE_REQUIREMENTS'],
      [() => (r().control.requirements = { codes: ['FIXTURE_LICENSE'] }), 'CREDENTIAL_NOT_CURRENT'],
      [() => (r().control.block = 'reject'), 'BLOCK_STATE_UNKNOWN'],
      [() => (r().control.block = 'BLOCKED'), 'ELIGIBILITY_BLOCKED'],
      [() => (r().control.area = 'reject'), 'SERVICE_AREA_UNKNOWN'],
    ];
    for (const [arrange, reason] of cases) {
      arrange();
      const refused = await appRejection(activate());
      expect(refused.code).toBe('SUPPLY_NOT_ELIGIBLE');
      expect(JSON.stringify(refused.details), reason).toContain(reason);
      expect(await snapshot(technician.id), reason).toEqual(before);
    }
    r().control.requirements = 'none';
    r().control.block = 'CLEAR';
    r().control.area = 'COVERED';
    // an approved-state technician whose profile is not approved cannot activate
    await db().transaction((tx) =>
      tx.query(
        'UPDATE supply.service_profiles SET approved_at = NULL, approved_by_user_id = NULL WHERE technician_id = $1',
        [technician.id],
      ),
    );
    const noProfile = await appRejection(activate());
    expect(noProfile.code).toBe('SUPPLY_SERVICE_PROFILE_NOT_APPROVED');
  });

  test('the manual payment confirmation is recorded with actor, reason and time, and rolls back with a refusal', async () => {
    const { technician } = await walk('documents'); // PAYMENT_PENDING
    const wrongOrder = await appRejection(
      r().run((tx) =>
        r().app.commands.confirmPaymentReadiness(tx, {
          actor: user(staff),
          operationId: newOperation(),
          technicianId: technician.id,
          body: { expected_version: technician.version, reason_code: 'not a code' },
        }),
      ),
    );
    expect(wrongOrder.code).toBe('SUPPLY_REQUEST_INVALID');
    // founder round 34 item 4 (G-OPSW-007-1 A): a well-formed code outside the approved list
    const unlisted = await appRejection(
      r().run((tx) =>
        r().app.commands.confirmPaymentReadiness(tx, {
          actor: user(staff),
          operationId: newOperation(),
          technicianId: technician.id,
          body: { expected_version: technician.version, reason_code: 'FIXTURE_MANUAL' },
        }),
      ),
    );
    expect(unlisted.code).toBe('SUPPLY_REQUEST_INVALID');
    const rowsBefore = await db().transaction(
      async (tx) =>
        (
          await tx.query('SELECT 1 FROM supply.manual_confirmations WHERE technician_id = $1', [
            technician.id,
          ])
        ).rowCount,
    );
    expect(rowsBefore).toBe(0);
    const done = await step(technician, 'payment', staff);
    expect(done.status).toBe('TRAINING_PENDING');
    const row = await db().transaction(
      async (tx) =>
        (
          await tx.query<{ confirmed_by_user_id: string; reason_code: string; confirmed_at: Date }>(
            'SELECT confirmed_by_user_id, reason_code, confirmed_at FROM supply.manual_confirmations WHERE technician_id = $1',
            [technician.id],
          )
        ).rows,
    );
    expect(row).toEqual([
      {
        confirmed_by_user_id: staff,
        reason_code: 'PAYEE_DETAILS_VERIFIED',
        confirmed_at: new Date('2026-11-08T12:00:00.000Z'),
      },
    ]);
    // a technician that is not at PAYMENT_PENDING records nothing
    const early = await walk('submit');
    const refused = await appRejection(step(early.technician, 'payment', staff));
    expect(refused.code).toBe('SUPPLY_INVALID_STATE_TRANSITION');
    const none = await db().transaction(
      async (tx) =>
        (
          await tx.query('SELECT 1 FROM supply.manual_confirmations WHERE technician_id = $1', [
            early.technician.id,
          ])
        ).rowCount,
    );
    expect(none).toBe(0);
  });

  test('actors: only the invited slot can be claimed, and only the technician submits their profile', async () => {
    const { technician, userId } = await walk('invited');
    // the day of the place is not the day of the person: that one comes when they start
    expect(technician.profile_started_at).toBeNull();
    const claimed = await step(technician, 'profile', userId);
    expect(claimed.created_at).toBe(technician.created_at);
    expect(Date.parse(claimed.profile_started_at ?? '')).toBeGreaterThan(
      Date.parse(claimed.created_at),
    );
    expect(claimed.status).toBe('PROFILE_STARTED');
    const again = await appRejection(step(claimed, 'profile', newId()));
    expect(again.code).toBe('SUPPLY_PROFILE_NOT_CLAIMABLE');
    const intruder = await appRejection(step(claimed, 'submit', newId()));
    expect(intruder.code).toBe('SUPPLY_ACTOR_NOT_PERMITTED');
    expect((await step(claimed, 'submit', userId)).status).toBe('IDENTITY_PENDING');
  });

  test('skills: unknown ids are a 4xx before the write, and the set is locked from review on (D14)', async () => {
    const { technician } = await walk('invited');
    const unknown = await appRejection(
      r().run((tx) =>
        r().app.commands.assignTechnicianSkills(tx, {
          actor: user(admin),
          operationId: newOperation(),
          technicianId: technician.id,
          body: { expected_version: technician.version, skill_ids: [newId()] },
        }),
      ),
    );
    expect(unknown.code).toBe('SUPPLY_REFERENCE_UNKNOWN');
    expect(unknown.status).toBe(422);
    const reviewing = await walk('sandbox');
    const locked = await appRejection(
      r().run((tx) =>
        r().app.commands.assignTechnicianSkills(tx, {
          actor: user(admin),
          operationId: newOperation(),
          technicianId: reviewing.technician.id,
          body: { expected_version: reviewing.technician.version, skill_ids: [] },
        }),
      ),
    );
    expect(locked.code).toBe('SUPPLY_SKILLS_LOCKED');
  });

  test('evidence: fails closed without a store or limits, checks the upload, and takes the bucket from the store', async () => {
    const { technician } = await walk('invited');
    const submitted = await r().run((tx) =>
      r().app.commands.submitCredential(tx, {
        actor: user(admin),
        operationId: newOperation(),
        holder: { technicianId: technician.id },
        body: { credential_code: 'FIXTURE_OTHER', kind: 'OTHER', expires_at: FUTURE },
      }),
    );
    const request = (rigUnderTest: Rig, body: unknown) =>
      rigUnderTest.run((tx) =>
        rigUnderTest.app.commands.requestCredentialEvidenceUpload(tx, {
          actor: user(admin),
          operationId: newOperation(),
          credentialId: submitted.data.id,
          body,
        }),
      );
    const noStore = buildRig(db(), createMemoryObjectStore(), { objectStore: undefined });
    expect(
      (await appRejection(request(noStore, { content_type: 'application/pdf', size_bytes: 10 })))
        .code,
    ).toBe('SUPPLY_STORAGE_UNAVAILABLE');
    const noLimits = buildRig(db(), createMemoryObjectStore(), { evidenceLimits: null });
    expect(
      (await appRejection(request(noLimits, { content_type: 'application/pdf', size_bytes: 10 })))
        .code,
    ).toBe('SUPPLY_EVIDENCE_LIMITS_NOT_SET');
    expect(
      (await appRejection(request(r(), { content_type: 'image/png', size_bytes: 10 }))).code,
    ).toBe('SUPPLY_EVIDENCE_LIMIT_EXCEEDED');
    expect(
      (await appRejection(request(r(), { content_type: 'application/pdf', size_bytes: 2_000_000 })))
        .code,
    ).toBe('SUPPLY_EVIDENCE_LIMIT_EXCEEDED');
    const store = createMemoryObjectStore({ bucket: 'configured-bucket' });
    const withStore = buildRig(db(), store);
    const issued = await request(withStore, { content_type: 'application/pdf', size_bytes: 500 });
    const evidence = await db().transaction((tx) => withStoreEvidence(tx, submitted.data.id));
    expect(evidence.bucket).toBe('configured-bucket');
    expect(evidence.verified_at).toBeNull();
    const confirm = () =>
      withStore.run((tx) =>
        withStore.app.commands.confirmCredentialEvidenceUpload(tx, {
          actor: user(admin),
          operationId: newOperation(),
          credentialId: submitted.data.id,
          evidenceId: issued.data.evidence_id,
          body: undefined,
        }),
      );
    expect((await appRejection(confirm())).code).toBe('SUPPLY_EVIDENCE_NOT_UPLOADED');
    store.put(`technicians/${technician.id}/credentials/${issued.data.evidence_id}`, {
      contentType: 'application/pdf',
      sizeBytes: 501,
    });
    expect((await appRejection(confirm())).code).toBe('SUPPLY_EVIDENCE_MISMATCH');
    expect(
      (await db().transaction((tx) => withStoreEvidence(tx, submitted.data.id))).verified_at,
    ).toBeNull();
  });

  test('a background check is read from the provider port and never from the caller (D16)', async () => {
    const { technician } = await walk('invited');
    const record = (rigUnderTest: Rig, reference: string) =>
      rigUnderTest.run((tx) =>
        rigUnderTest.app.commands.recordBackgroundCheck(tx, {
          actor: user(staff),
          operationId: newOperation(),
          technicianId: technician.id,
          body: { provider_key: 'fixture-provider', provider_reference: reference },
        }),
      );
    const unknownReference = await appRejection(record(r(), 'nope'));
    expect(unknownReference.code).toBe('SUPPLY_BACKGROUND_CHECK_UNAVAILABLE');
    const refusing = buildRig(db(), createMemoryObjectStore(), {
      backgroundCheck: refusingBackgroundCheckPort,
    });
    expect((await appRejection(record(refusing, 'ref-1'))).code).toBe(
      'SUPPLY_BACKGROUND_CHECK_UNAVAILABLE',
    );
    expect((await record(r(), 'ref-1')).data.outcome_code).toBe('FIXTURE_CLEAR');
    const rows = await db().transaction(
      async (tx) =>
        (
          await tx.query(
            'SELECT outcome_code FROM supply.background_checks WHERE technician_id = $1',
            [technician.id],
          )
        ).rows,
    );
    expect(rows).toHaveLength(1); // only the fake's read, recorded once; the refusing port added none
  });

  test('insurance is held by the contractor only, and a credential kind is a licence or another (D15)', async () => {
    const { contractorId, technician } = await walk('invited');
    const insuranceBody = {
      credential_code: 'FIXTURE_INSURANCE',
      carrier_name: 'needle-carrier-1',
      policy_number: 'needle-policy-1',
      effective_at: '2026-01-01T00:00:00Z',
      expires_at: FUTURE,
    };
    const technicianHeld = await appRejection(
      r().run((tx) =>
        r().app.commands.recordInsurance(tx, {
          actor: user(admin),
          operationId: newOperation(),
          holder: { technicianId: technician.id },
          body: insuranceBody,
        }),
      ),
    );
    expect(technicianHeld.code).toBe('SUPPLY_CREDENTIAL_HOLDER_INVALID');
    const asLicenceKind = await appRejection(
      r().run((tx) =>
        r().app.commands.submitCredential(tx, {
          actor: user(admin),
          operationId: newOperation(),
          holder: { technicianId: technician.id },
          body: { credential_code: 'FIXTURE_INSURANCE', kind: 'INSURANCE' },
        }),
      ),
    );
    expect(asLicenceKind.code).toBe('SUPPLY_REQUEST_INVALID');
    const held = await r().run((tx) =>
      r().app.commands.recordInsurance(tx, {
        actor: user(admin),
        operationId: newOperation(),
        holder: { contractorId },
        body: insuranceBody,
      }),
    );
    expect([held.data.kind, held.data.technician_id]).toEqual(['INSURANCE', null]);
    expect(JSON.stringify([held.data, r().sink.records])).not.toContain('needle-policy-1');
    // the typed policy detail is the reviewer's evidence read only (OD-SUP-007-01): every other
    // Supply read of this credential withholds each field, value and name
    const otherReads = JSON.stringify([
      held.data,
      await r().app.queries.getCredentialStatus(held.data.id),
      await r().app.queries.listContractorCredentials(contractorId),
      auditRows(held.data.id),
      r().sink.records,
    ]);
    expect(otherReads).toContain(held.data.id);
    expect(otherReads).not.toMatch(
      /needle-policy-1|needle-carrier-1|carrier_name|policy_number|typed_detail/,
    );
    // no event payload of the credential or the company carries a value or a name
    const events = [
      ...(await readOutboxEvents(db(), { aggregateId: held.data.id })),
      ...(await readOutboxEvents(db(), { aggregateId: contractorId })),
    ];
    expect(events.map((event) => event.aggregate_id)).toContain(held.data.id);
    expect(
      JSON.stringify(events.map((event) => [event.payload_json, event.metadata_json])),
    ).not.toMatch(/needle-policy-1|needle-carrier-1|carrier_name|policy_number|typed_detail/);
  });

  async function withStoreEvidence2(credentialId: string) {
    return db().transaction(async (tx) => {
      const { rows } = await tx.query<{ verified_at: Date | null }>(
        'SELECT verified_at FROM supply.evidence_objects WHERE owner_entity_id = $1',
        [credentialId],
      );
      return rows;
    });
  }

  /** A technician-held licence with a confirmed upload, started to VERIFYING. */
  async function licenceUnderVerification(technician: TechnicianView) {
    const submitted = await r().run((tx) =>
      r().app.commands.submitCredential(tx, {
        actor: user(admin),
        operationId: newOperation(),
        holder: { technicianId: technician.id },
        body: {
          credential_code: 'FIXTURE_LICENSE',
          kind: 'LICENSE',
          expires_at: FUTURE,
          license: {
            license_number: 'n-1',
            issuing_authority: 'Fixture Board',
            jurisdiction: 'US-TX',
          },
        },
      }),
    );
    const credentialId = submitted.data.id;
    const upload = await r().run((tx) =>
      r().app.commands.requestCredentialEvidenceUpload(tx, {
        actor: user(admin),
        operationId: newOperation(),
        credentialId,
        body: { content_type: 'application/pdf', size_bytes: 10 },
      }),
    );
    const evidenceId = upload.data.evidence_id;
    r().store.put(`technicians/${technician.id}/credentials/${evidenceId}`, {
      contentType: 'application/pdf',
      sizeBytes: 10,
    });
    const confirmOperation = newOperation();
    const confirm = () =>
      r().run((tx) =>
        r().app.commands.confirmCredentialEvidenceUpload(tx, {
          actor: user(admin),
          operationId: confirmOperation,
          credentialId,
          evidenceId,
          body: undefined,
        }),
      );
    const started = await r().run((tx) =>
      r().app.commands.startCredentialVerification(tx, {
        actor: user(staff),
        operationId: newOperation(),
        credentialId,
        body: { expected_version: submitted.data.version },
      }),
    );
    return { credentialId, evidenceId, confirm, version: started.data.version };
  }

  test('replay adds no audit row for verify, approve, activate, background check and evidence confirm (D11, AC retried command)', async () => {
    // approve and activate on a technician walked to REVIEW
    const { technician } = await walk('sandbox');
    const approveInput = {
      actor: user(staff),
      operationId: newOperation(),
      technicianId: technician.id,
      body: { expected_version: technician.version },
    };
    const approved = await r().run((tx) => r().app.commands.approveTechnician(tx, approveInput));
    const afterApprove = auditRows(technician.id).length;
    const approvedAgain = await r().run((tx) =>
      r().app.commands.approveTechnician(tx, approveInput),
    );
    expect(approvedAgain.outcome).toBe('unchanged');
    expect(approvedAgain.data).toEqual(approved.data);
    expect(auditRows(technician.id)).toHaveLength(afterApprove);
    // the approval's own values, not only the derived flag (m-7)
    const profile = await db().transaction(async (tx) => {
      const { rows } = await tx.query<{
        approved_at: Date | null;
        approved_by_user_id: string | null;
      }>(
        'SELECT approved_at, approved_by_user_id FROM supply.service_profiles WHERE technician_id = $1',
        [technician.id],
      );
      return rows;
    });
    expect(profile).toEqual([
      { approved_at: new Date('2026-11-08T12:00:00.000Z'), approved_by_user_id: staff },
    ]);

    const licence = await licenceUnderVerification(technician);
    const verifyInput = {
      actor: user(staff),
      operationId: newOperation(),
      credentialId: licence.credentialId,
      body: { expected_version: licence.version },
    };
    // before the upload is confirmed the credential cannot be verified (G-5)
    const unconfirmed = await appRejection(
      r().run((tx) =>
        r().app.commands.verifyCredential(tx, { ...verifyInput, operationId: newOperation() }),
      ),
    );
    expect(unconfirmed.code).toBe('SUPPLY_CREDENTIAL_EVIDENCE_MISSING');
    await licence.confirm();
    const confirmAudits = auditRows(licence.credentialId).length;
    const confirmedAgain = await licence.confirm();
    expect(confirmedAgain.outcome).toBe('unchanged');
    expect(auditRows(licence.credentialId)).toHaveLength(confirmAudits);

    const verified = await r().run((tx) => r().app.commands.verifyCredential(tx, verifyInput));
    const afterVerify = auditRows(licence.credentialId).length;
    const verifiedAgain = await r().run((tx) => r().app.commands.verifyCredential(tx, verifyInput));
    expect(verifiedAgain.outcome).toBe('unchanged');
    expect(verifiedAgain.data).toEqual(verified.data);
    expect(auditRows(licence.credentialId)).toHaveLength(afterVerify);

    await coverContractor(technician.contractor_id);
    r().control.requirements = { codes: ['FIXTURE_LICENSE'] };
    const activateInput = {
      actor: user(staff),
      operationId: newOperation(),
      technicianId: technician.id,
      body: { expected_version: approved.data.version },
    };
    const active = await r().run((tx) => r().app.commands.activateTechnician(tx, activateInput));
    const afterActivate = auditRows(technician.id).length;
    const activeAgain = await r().run((tx) =>
      r().app.commands.activateTechnician(tx, activateInput),
    );
    expect(activeAgain.outcome).toBe('unchanged');
    expect(activeAgain.data).toEqual(active.data);
    expect(auditRows(technician.id)).toHaveLength(afterActivate);

    const checkInput = {
      actor: user(staff),
      operationId: newOperation(),
      technicianId: technician.id,
      body: { provider_key: 'fixture-provider', provider_reference: 'ref-1' },
    };
    const check = await r().run((tx) => r().app.commands.recordBackgroundCheck(tx, checkInput));
    const afterCheck = auditRows(technician.id).length;
    const checkAgain = await r().run((tx) =>
      r().app.commands.recordBackgroundCheck(tx, checkInput),
    );
    expect(checkAgain.outcome).toBe('unchanged');
    expect(checkAgain.data).toEqual(check.data);
    expect(auditRows(technician.id)).toHaveLength(afterCheck);
    const checks = await db().transaction(
      async (tx) =>
        (
          await tx.query('SELECT 1 FROM supply.background_checks WHERE technician_id = $1', [
            technician.id,
          ])
        ).rowCount,
    );
    expect(checks).toBe(1);
  });

  test('payment confirmation and activation apply the independence check, and an unknown scope refuses (m-1)', async () => {
    const paying = await walk('documents'); // PAYMENT_PENDING
    const pay = (version: number, actorId = staff) =>
      r().run((tx) =>
        r().app.commands.confirmPaymentReadiness(tx, {
          actor: user(actorId),
          operationId: newOperation(),
          technicianId: paying.technician.id,
          body: { expected_version: version, reason_code: 'PAYEE_DETAILS_VERIFIED' },
        }),
      );
    r().control.scope = [paying.contractorId];
    expect((await appRejection(pay(paying.technician.version))).code).toBe(
      'SUPPLY_SELF_APPROVAL_REFUSED',
    );
    r().control.scope = 'reject';
    expect((await appRejection(pay(paying.technician.version))).code).toBe(
      'SUPPLY_DECIDER_SCOPE_UNKNOWN',
    );
    r().control.scope = [];
    // the technician cannot confirm their own payment, whatever their scope says
    expect((await appRejection(pay(paying.technician.version, paying.userId))).code).toBe(
      'SUPPLY_SELF_APPROVAL_REFUSED',
    );
    expect(
      await db().transaction(
        async (tx) =>
          (
            await tx.query('SELECT 1 FROM supply.manual_confirmations WHERE technician_id = $1', [
              paying.technician.id,
            ])
          ).rowCount,
      ),
    ).toBe(0);

    const approved = await walk('approve');
    await coverContractor(approved.contractorId);
    r().control.requirements = { codes: [] as string[] }; // no usable set: the check must refuse before eligibility is asked
    const activate = (actorId = staff) =>
      r().run((tx) =>
        r().app.commands.activateTechnician(tx, {
          actor: user(actorId),
          operationId: newOperation(),
          technicianId: approved.technician.id,
          body: { expected_version: approved.technician.version },
        }),
      );
    const requirementReads = r().control.calls.requirements;
    r().control.scope = [approved.contractorId];
    expect((await appRejection(activate())).code).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
    r().control.scope = 'reject';
    expect((await appRejection(activate())).code).toBe('SUPPLY_DECIDER_SCOPE_UNKNOWN');
    r().control.scope = [];
    expect((await appRejection(activate(approved.userId))).code).toBe(
      'SUPPLY_SELF_APPROVAL_REFUSED',
    );
    expect(r().control.calls.requirements).toBe(requirementReads);

    // a refused state asks Identity nothing (N-2): payment on an onboarding step that is not
    // PAYMENT_PENDING, activation of a technician already ended
    const early = await walk('submit');
    const ended = await walk('approve');
    const scopeReads = r().control.calls.scope;
    const requirementReadsNow = r().control.calls.requirements;
    const wrongPayment = await appRejection(
      r().run((tx) =>
        r().app.commands.confirmPaymentReadiness(tx, {
          actor: user(staff),
          operationId: newOperation(),
          technicianId: early.technician.id,
          body: {
            expected_version: early.technician.version,
            reason_code: 'PAYEE_DETAILS_VERIFIED',
          },
        }),
      ),
    );
    expect(wrongPayment.code).toBe('SUPPLY_INVALID_STATE_TRANSITION');
    const ending = await r().run((tx) =>
      r().app.commands.deactivateTechnician(tx, {
        actor: user(admin),
        operationId: newOperation(),
        technicianId: ended.technician.id,
        body: { expected_version: ended.technician.version, reason_code: 'FIXTURE_ENDED' },
      }),
    );
    const wrongActivate = await appRejection(
      r().run((tx) =>
        r().app.commands.activateTechnician(tx, {
          actor: user(staff),
          operationId: newOperation(),
          technicianId: ended.technician.id,
          body: { expected_version: ending.data.version },
        }),
      ),
    );
    expect(wrongActivate.code).toBe('SUPPLY_INVALID_STATE_TRANSITION');
    expect(r().control.calls.scope).toBe(scopeReads);
    expect(r().control.calls.requirements).toBe(requirementReadsNow);
  });

  test('a step confirmation applies the independence check before the policy is asked (FIX-SUP-005)', async () => {
    const early = await walk('submit'); // IDENTITY_PENDING
    const confirm = (actorId = staff) =>
      r().run((tx) =>
        r().app.commands.confirmOnboardingStep(tx, {
          actor: user(actorId),
          operationId: newOperation(),
          technicianId: early.technician.id,
          step: 'identity',
          body: { expected_version: early.technician.version },
        }),
      );
    const gateReads = r().control.calls.gate;
    const before = await snapshot(early.technician.id);
    r().control.scope = [early.contractorId];
    expect((await appRejection(confirm())).code).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
    r().control.scope = 'reject';
    expect((await appRejection(confirm())).code).toBe('SUPPLY_DECIDER_SCOPE_UNKNOWN');
    r().control.scope = [];
    expect((await appRejection(confirm(early.userId))).code).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
    // refused before the gate was asked, and nothing changed
    expect(r().control.calls.gate).toBe(gateReads);
    expect(await snapshot(early.technician.id)).toEqual(before);
    // a person of no company confirms
    expect((await confirm()).data.status).toBe('DOCUMENTS_PENDING');
  });

  test('concurrent payment confirmations: one wins, the other refuses, one record stays for the winner (m-6)', async () => {
    const { technician } = await walk('documents');
    const other = newId();
    const confirmBy = (actorId: string) =>
      r().run((tx) =>
        r().app.commands.confirmPaymentReadiness(tx, {
          actor: user(actorId),
          operationId: newOperation(),
          technicianId: technician.id,
          body: { expected_version: technician.version, reason_code: 'PAYEE_DETAILS_VERIFIED' },
        }),
      );
    const results = await Promise.allSettled([confirmBy(staff), confirmBy(other)]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((x): x is PromiseRejectedResult => x.status === 'rejected');
    expect(['VERSION_CONFLICT', 'SUPPLY_INVALID_STATE_TRANSITION']).toContain(
      (lost?.reason as { code?: string } | undefined)?.code,
    );
    const winner = results[0].status === 'fulfilled' ? staff : other;
    const rows = await db().transaction(async (tx) => {
      const { rows } = await tx.query<{ confirmed_by_user_id: string }>(
        'SELECT confirmed_by_user_id FROM supply.manual_confirmations WHERE technician_id = $1',
        [technician.id],
      );
      return rows;
    });
    expect(rows).toEqual([{ confirmed_by_user_id: winner }]);
    expect(
      auditRows(technician.id).filter((a) => a.action === 'technician.payment-readiness-confirm'),
    ).toHaveLength(1);
    // the record is never updated
    const update = await db()
      .transaction((tx) =>
        tx.query(
          "UPDATE supply.manual_confirmations SET reason_code = 'CHANGED' WHERE technician_id = $1",
          [technician.id],
        ),
      )
      .then(
        () => 'updated',
        (error: unknown) => (error instanceof Error ? error.name : 'failed'),
      );
    expect(update).not.toBe('updated');
  });

  test('evidence: only a credential still under review takes a confirmation, and open slots are bounded (m-3, m-4)', async () => {
    const { technician } = await walk('invited');
    const licence = await licenceUnderVerification(technician);
    // reject the credential while the first slot is confirmed; a second slot stays pending
    const second = await r().run((tx) =>
      r().app.commands.requestCredentialEvidenceUpload(tx, {
        actor: user(admin),
        operationId: newOperation(),
        credentialId: licence.credentialId,
        body: { content_type: 'application/pdf', size_bytes: 10 },
      }),
    );
    await r().run((tx) =>
      r().app.commands.rejectCredential(tx, {
        actor: user(staff),
        operationId: newOperation(),
        credentialId: licence.credentialId,
        body: { expected_version: licence.version, reason_code: 'DOCUMENT_UNREADABLE' },
      }),
    );
    r().store.put(`technicians/${technician.id}/credentials/${second.data.evidence_id}`, {
      contentType: 'application/pdf',
      sizeBytes: 10,
    });
    const late = await appRejection(
      r().run((tx) =>
        r().app.commands.confirmCredentialEvidenceUpload(tx, {
          actor: user(admin),
          operationId: newOperation(),
          credentialId: licence.credentialId,
          evidenceId: second.data.evidence_id,
          body: undefined,
        }),
      ),
    );
    expect(late.code).toBe('SUPPLY_INVALID_STATE_TRANSITION');

    // a credential with five open slots takes no sixth
    const fresh = await walk('invited');
    const submitted = await r().run((tx) =>
      r().app.commands.submitCredential(tx, {
        actor: user(admin),
        operationId: newOperation(),
        holder: { technicianId: fresh.technician.id },
        body: { credential_code: 'FIXTURE_OTHER', kind: 'OTHER' },
      }),
    );
    const request = () =>
      r().run((tx) =>
        r().app.commands.requestCredentialEvidenceUpload(tx, {
          actor: user(admin),
          operationId: newOperation(),
          credentialId: submitted.data.id,
          body: { content_type: 'application/pdf', size_bytes: 10 },
        }),
      );
    for (let n = 0; n < 5; n += 1) await request();
    expect((await appRejection(request())).code).toBe('SUPPLY_EVIDENCE_SLOTS_FULL');
    const slots = await db().transaction(
      async (tx) =>
        (
          await tx.query('SELECT 1 FROM supply.evidence_objects WHERE owner_entity_id = $1', [
            submitted.data.id,
          ])
        ).rowCount,
    );
    expect(slots).toBe(5);
  });

  test('a failing object store refuses and writes nothing (store throws)', async () => {
    const { technician } = await walk('invited');
    const submitted = await r().run((tx) =>
      r().app.commands.submitCredential(tx, {
        actor: user(admin),
        operationId: newOperation(),
        holder: { technicianId: technician.id },
        body: { credential_code: 'FIXTURE_OTHER', kind: 'OTHER' },
      }),
    );
    const good = createMemoryObjectStore({ now: () => new Date('2026-11-08T12:00:00.000Z') });
    const broken = {
      ...good,
      bucket: good.bucket,
      signUpload: () => {
        throw new Error('storage down');
      },
      inspect: () => Promise.reject(new Error('storage down')),
    };
    const failing = buildRig(db(), broken);
    const count = async () =>
      db().transaction(
        async (tx) =>
          (
            await tx.query('SELECT 1 FROM supply.evidence_objects WHERE owner_entity_id = $1', [
              submitted.data.id,
            ])
          ).rowCount,
      );
    await expect(
      failing.run((tx) =>
        failing.app.commands.requestCredentialEvidenceUpload(tx, {
          actor: user(admin),
          operationId: newOperation(),
          credentialId: submitted.data.id,
          body: { content_type: 'application/pdf', size_bytes: 10 },
        }),
      ),
    ).rejects.toThrow('storage down');
    expect(await count()).toBe(0);
    // a pending slot made with a working store; confirming through the broken one changes nothing
    const upload = await r().run((tx) =>
      r().app.commands.requestCredentialEvidenceUpload(tx, {
        actor: user(admin),
        operationId: newOperation(),
        credentialId: submitted.data.id,
        body: { content_type: 'application/pdf', size_bytes: 10 },
      }),
    );
    await expect(
      failing.run((tx) =>
        failing.app.commands.confirmCredentialEvidenceUpload(tx, {
          actor: user(admin),
          operationId: newOperation(),
          credentialId: submitted.data.id,
          evidenceId: upload.data.evidence_id,
          body: undefined,
        }),
      ),
    ).rejects.toThrow('storage down');
    expect(await withStoreEvidence2(submitted.data.id)).toEqual([{ verified_at: null }]);
    expect(failing.audits).toHaveLength(0);
  });
});

async function withStoreEvidence(tx: Transaction, credentialId: string) {
  const { rows } = await tx.query<{ bucket: string; verified_at: Date | null }>(
    'SELECT bucket, verified_at FROM supply.evidence_objects WHERE owner_entity_id = $1 ORDER BY created_at DESC',
    [credentialId],
  );
  const row = rows[0];
  if (row === undefined) throw new Error('no evidence row');
  return row;
}
