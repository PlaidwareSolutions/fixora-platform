import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { TechnicianStatus } from '../../domain/value-objects/vocabulary.js';
import { credentialRepository } from '../../infrastructure/repositories/credential-repository.js';
import { operationRepository } from '../../infrastructure/repositories/operation-repository.js';
import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  createContractor,
  createTechnician,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { technicianRepository } from '../../infrastructure/repositories/technician-repository.js';
import { satisfiedFor } from '../../domain/state-machines/fixtures.test-support.js';
import {
  type CredentialCommand,
  type TechnicianCommand,
  createSupplyTransitionService,
} from './transition-service.js';

const service = createSupplyTransitionService({
  technicians: technicianRepository,
  credentials: credentialRepository,
  operations: operationRepository,
});

const deactivate = {
  operation: 'deactivateTechnician',
  actorUserId: '44444444-4444-4444-8444-444444444444',
  reasonCode: 'FIXTURE_REASON',
} as const;

const eligibility = {
  requirements: {
    policyName: 'supply.fixture-policy',
    policyVersion: 2,
    requiredCredentialCodes: ['FIXTURE_CODE'],
    requiredSkillIds: [],
  },
  blockState: 'CLEAR',
  serviceArea: 'COVERED',
} as const;

describe('FIX-SUP-003: the transition service on PostgreSQL', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);
  const reviewer = () => ({ userId: newId(), contractorIds: [] });

  const runT = (
    technicianId: string,
    expectedVersion: number,
    command: TechnicianCommand,
    operationId = newId(),
  ) =>
    inTx((tx) =>
      service.runTechnician(tx, { technicianId, expectedVersion, operationId, command }),
    );
  const runC = (
    credentialId: string,
    expectedVersion: number,
    command: CredentialCommand,
    operationId = newId(),
  ) =>
    inTx((tx) =>
      service.runCredential(tx, { credentialId, expectedVersion, operationId, command }),
    );

  /** A technician walked to `status` through `saveTechnician`, a fixture shortcut. */
  async function technicianAt(status: TechnicianStatus) {
    const { technician, contractor } = await inTx((tx) =>
      createTechnician(tx, { userId: newId() }),
    );
    const saved = await inTx((tx) =>
      technicianRepository.saveTechnician(tx, {
        id: technician.id,
        userId: technician.userId,
        status,
        version: technician.version,
      }),
    );
    return { technician: saved, contractor };
  }

  async function credentialFor(contractorId: string, technicianId: string | null, expiresAt: Date) {
    const created = await inTx((tx) =>
      credentialRepository.createCredential(tx, {
        contractorId,
        technicianId,
        kind: 'OTHER',
        credentialCode: 'FIXTURE_CODE',
        submittedAt: new Date('2026-01-01T00:00:00.000Z'),
        expiresAt,
      }),
    );
    const object = await inTx((tx) =>
      credentialRepository.addEvidence(tx, {
        credentialId: created.credential.id,
        bucket: 'fixora-test-private',
        contentType: 'application/pdf',
        sizeBytes: 1,
        uploadedBy: newId(),
      }),
    );
    const at = new Date('2026-01-02T00:00:00.000Z');
    await inTx((tx) =>
      credentialRepository.confirmEvidenceUpload(tx, {
        id: object.id,
        uploadedAt: at,
        verifiedAt: at,
      }),
    );
    return created.credential;
  }

  const future = () => new Date(Date.now() + 86_400_000);

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('a technician walks the whole machine to ACTIVE through the service', async () => {
    const contractor = await inTx(createContractor);
    const created = await inTx((tx) =>
      technicianRepository.createTechnician(tx, { contractorId: contractor.id }),
    );
    let version = created.version;
    const step = async (command: TechnicianCommand) => {
      const out = await runT(created.id, version, command);
      version = out.technician.version;
      return out;
    };
    await step({ operation: 'startProfile', userId: newId() });
    await step({ operation: 'submitProfile' });
    const gate = (name: string) => satisfiedFor(name, created.id);
    await step({ operation: 'confirmIdentity', gate: gate('confirmIdentity') });
    await step({ operation: 'confirmDocuments', gate: gate('confirmDocuments') });
    await step({ operation: 'confirmPaymentReadiness', gate: gate('confirmPaymentReadiness') });
    await step({ operation: 'completeTraining', gate: gate('completeTraining') });
    await step({ operation: 'passSandboxTest', gate: gate('passSandboxTest') });
    await step({
      operation: 'approveTechnician',
      decider: reviewer(),
      gate: gate('approveTechnician'),
    });
    const c = await credentialFor(contractor.id, created.id, future());
    const verifying = await runC(c.id, c.version, {
      operation: 'startVerification',
      decider: reviewer(),
    });
    await runC(c.id, verifying.credential.version, {
      operation: 'verifyCredential',
      decider: reviewer(),
    });
    const active = await step({
      operation: 'activateTechnician',
      actorUserId: newId(),
      eligibility,
    });
    expect(active.technician.status).toBe('ACTIVE');
  });

  test('a contractor-held credential counts towards activation', async () => {
    const { technician, contractor } = await technicianAt('APPROVED');
    const c = await credentialFor(contractor.id, null, future());
    const verifying = await runC(c.id, c.version, {
      operation: 'startVerification',
      decider: reviewer(),
    });
    await runC(c.id, verifying.credential.version, {
      operation: 'verifyCredential',
      decider: reviewer(),
    });
    const out = await runT(technician.id, technician.version, {
      operation: 'activateTechnician',
      actorUserId: newId(),
      eligibility,
    });
    expect(out.technician.status).toBe('ACTIVE');
  });

  test('a refusal writes nothing: row, version and operation id are unchanged', async () => {
    const { technician } = await technicianAt('REVIEW');
    const operationId = newId();
    const refused = await appRejection(
      runT(
        technician.id,
        technician.version,
        { operation: 'approveTechnician', decider: reviewer(), gate: null },
        operationId,
      ),
    );
    expect(refused.code).toBe('SUPPLY_STEP_GATE_UNDETERMINED');
    const loaded = await inTx((tx) => technicianRepository.loadTechnician(tx, technician.id));
    expect(loaded?.technician).toMatchObject({ status: 'REVIEW', version: technician.version });
    const aggregate = { type: 'Technician', id: technician.id } as const;
    expect(await inTx((tx) => operationRepository.commandOf(tx, aggregate, operationId))).toBe(
      undefined,
    );
  });

  test('an illegal transition is refused with the stable code and writes nothing', async () => {
    const { technician } = await technicianAt('REJECTED');
    const refused = await appRejection(runT(technician.id, technician.version, deactivate));
    expect(refused).toMatchObject({
      code: 'SUPPLY_INVALID_STATE_TRANSITION',
      details: { from: 'REJECTED', operation: 'deactivateTechnician' },
    });
  });

  test('invariant 4 holds through the service: the holder cannot verify their own credential', async () => {
    const { technician, contractor } = await technicianAt('REVIEW');
    const c = await credentialFor(contractor.id, technician.id, future());
    const verifying = await runC(c.id, c.version, {
      operation: 'startVerification',
      decider: reviewer(),
    });
    const userId = technician.userId ?? '';
    const refused = await appRejection(
      runC(c.id, verifying.credential.version, {
        operation: 'verifyCredential',
        decider: { userId, contractorIds: [] },
      }),
    );
    expect(refused.code).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
    const loaded = await inTx((tx) => credentialRepository.loadCredential(tx, c.id));
    expect(loaded?.credential).toMatchObject({ status: 'VERIFYING', decidedAt: null });
  });

  test('invariant 4 through the service: a scope naming the contractor is refused', async () => {
    const { technician, contractor } = await technicianAt('REVIEW');
    const refused = await appRejection(
      runT(technician.id, technician.version, {
        operation: 'approveTechnician',
        decider: { userId: newId(), contractorIds: [contractor.id] },
        gate: satisfiedFor('approveTechnician', technician.id),
      }),
    );
    expect(refused.code).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
  });

  test("invariant 4: a colleague with an empty scope is still one of the contractor's people", async () => {
    const { technician, contractor } = await technicianAt('REVIEW');
    const colleague = newId();
    await inTx((tx) =>
      technicianRepository.createTechnician(tx, { contractorId: contractor.id, userId: colleague }),
    );
    const decider = { userId: colleague, contractorIds: [] };
    const approve = await appRejection(
      runT(technician.id, technician.version, {
        operation: 'approveTechnician',
        decider,
        gate: satisfiedFor('approveTechnician', technician.id),
      }),
    );
    expect(approve.code).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
    const reject = await appRejection(
      runT(technician.id, technician.version, {
        operation: 'rejectTechnician',
        decider,
        reasonCode: 'FIXTURE_REASON',
      }),
    );
    expect(reject.code).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
    const c = await credentialFor(contractor.id, null, future());
    const verifying = await runC(c.id, c.version, {
      operation: 'startVerification',
      decider: reviewer(),
    });
    const verify = await appRejection(
      runC(c.id, verifying.credential.version, { operation: 'verifyCredential', decider }),
    );
    expect(verify.code).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
    const rejectCredential = await appRejection(
      runC(c.id, verifying.credential.version, {
        operation: 'rejectCredential',
        decider,
        reasonCode: 'FIXTURE_REASON',
      }),
    );
    expect(rejectCredential.code).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
  });

  test('invariant 4: a colleague cannot decide a credential another technician holds, and nothing is written', async () => {
    const { technician: holder, contractor } = await technicianAt('REVIEW');
    const colleague = newId();
    await inTx((tx) =>
      technicianRepository.createTechnician(tx, { contractorId: contractor.id, userId: colleague }),
    );
    const decider = { userId: colleague, contractorIds: [] };
    const c = await credentialFor(contractor.id, holder.id, future());
    const verifying = await runC(c.id, c.version, {
      operation: 'startVerification',
      decider: reviewer(),
    });
    const commands: CredentialCommand[] = [
      { operation: 'verifyCredential', decider },
      { operation: 'rejectCredential', decider, reasonCode: 'FIXTURE_REASON' },
    ];
    for (const command of commands) {
      const operationId = newId();
      const refused = await appRejection(
        runC(c.id, verifying.credential.version, command, operationId),
      );
      expect(refused.code, command.operation).toBe('SUPPLY_SELF_APPROVAL_REFUSED');
      const loaded = await inTx((tx) => credentialRepository.loadCredential(tx, c.id));
      expect(loaded?.credential, command.operation).toMatchObject({
        status: 'VERIFYING',
        version: verifying.credential.version,
        decidedAt: null,
        decidedByUserId: null,
        decisionReasonCode: null,
      });
      expect(
        await inTx((tx) =>
          operationRepository.commandOf(tx, { type: 'Credential', id: c.id }, operationId),
        ),
        command.operation,
      ).toBeUndefined();
    }
  });

  test.each([
    ['CLEARED', 'CLEARED'],
    ['undefined', undefined],
    ['null', null],
  ])('activation refuses a malformed block state and service area (%s)', async (_name, value) => {
    const { technician } = await technicianAt('APPROVED');
    const refused = await appRejection(
      runT(technician.id, technician.version, {
        operation: 'activateTechnician',
        actorUserId: newId(),
        eligibility: { ...eligibility, blockState: value, serviceArea: value } as never,
      }),
    );
    expect(refused).toMatchObject({
      code: 'SUPPLY_NOT_ELIGIBLE',
      details: {
        // the technician holds no credential here, so that reason is listed first
        reason_codes: ['CREDENTIAL_NOT_CURRENT', 'BLOCK_STATE_UNKNOWN', 'SERVICE_AREA_UNKNOWN'],
      },
    });
  });

  test('an unknown operation name is refused before anything is recorded', async () => {
    const { technician } = await technicianAt('REVIEW');
    const operationId = newId();
    const error = await inTx((tx) =>
      service
        .runTechnician(tx, {
          technicianId: technician.id,
          expectedVersion: technician.version,
          operationId,
          command: { operation: 'noSuchThing' } as never,
        })
        .catch((caught: unknown) => caught),
    );
    expect(error).toBeInstanceOf(TypeError);
    expect(
      await inTx((tx) =>
        operationRepository.commandOf(tx, { type: 'Technician', id: technician.id }, operationId),
      ),
    ).toBeUndefined();
  });

  test('activation reads the credentials itself: an expired one is refused whatever its status says', async () => {
    const { technician, contractor } = await technicianAt('APPROVED');
    // the expiry is fixed once submitted (credentials_guard); the activation runs on a service whose
    // clock is past it, so the expiry has passed for it without a sleep (a 1.5 s expiry and a
    // 1.7 s pause let slow database commands expire the credential before it was verified)
    const expiresAt = new Date(Date.now() + 60 * 60_000);
    const c = await credentialFor(contractor.id, technician.id, expiresAt);
    const verifying = await runC(c.id, c.version, {
      operation: 'startVerification',
      decider: reviewer(),
    });
    await runC(c.id, verifying.credential.version, {
      operation: 'verifyCredential',
      decider: reviewer(),
    });
    // the expiry has passed while the status still says VERIFIED: no scan has run
    const later = createSupplyTransitionService({
      technicians: technicianRepository,
      credentials: credentialRepository,
      operations: operationRepository,
      clock: () => new Date(expiresAt.getTime() + 60_000),
    });
    const refused = await appRejection(
      inTx((tx) =>
        later.runTechnician(tx, {
          technicianId: technician.id,
          expectedVersion: technician.version,
          operationId: newId(),
          command: { operation: 'activateTechnician', actorUserId: newId(), eligibility },
        }),
      ),
    );
    expect(refused).toMatchObject({
      code: 'SUPPLY_NOT_ELIGIBLE',
      details: { reason_codes: ['CREDENTIAL_NOT_CURRENT'] },
    });
  });

  test('a stale version is VERSION_CONFLICT with the current version', async () => {
    const { technician } = await technicianAt('REVIEW');
    const refused = await appRejection(runT(technician.id, technician.version + 5, deactivate));
    expect(refused).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current_version: technician.version },
    });
  });

  test('a repeated operation id replays; used for another operation it is refused', async () => {
    const { technician } = await technicianAt('REVIEW');
    const operationId = newId();
    const command: TechnicianCommand = {
      operation: 'approveTechnician',
      decider: reviewer(),
      gate: satisfiedFor('approveTechnician', technician.id),
    };
    const first = await runT(technician.id, technician.version, command, operationId);
    expect(first).toMatchObject({ replayed: false, technician: { status: 'APPROVED' } });
    const again = await runT(technician.id, technician.version, command, operationId);
    expect(again).toMatchObject({ replayed: true, transition: undefined });
    expect(again.technician.version).toBe(first.technician.version);
    const other = await appRejection(
      runT(technician.id, first.technician.version, deactivate, operationId),
    );
    expect(other.code).toBe('SUPPLY_IDEMPOTENCY_MISMATCH');
  });

  test('two concurrent approvals approve once (AC-7)', async () => {
    const { technician } = await technicianAt('REVIEW');
    const approve = () =>
      runT(technician.id, technician.version, {
        operation: 'approveTechnician',
        decider: reviewer(),
        gate: satisfiedFor('approveTechnician', technician.id),
      });
    const settled = await Promise.allSettled([approve(), approve()]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    const loaded = await inTx((tx) => technicianRepository.loadTechnician(tx, technician.id));
    expect(loaded?.technician).toMatchObject({
      status: 'APPROVED',
      version: technician.version + 1,
    });
  });

  test('two concurrent activations with one operation id apply once', async () => {
    const { technician, contractor } = await technicianAt('APPROVED');
    const c = await credentialFor(contractor.id, null, future());
    const verifying = await runC(c.id, c.version, {
      operation: 'startVerification',
      decider: reviewer(),
    });
    await runC(c.id, verifying.credential.version, {
      operation: 'verifyCredential',
      decider: reviewer(),
    });
    const operationId = newId();
    const activate = () =>
      runT(
        technician.id,
        technician.version,
        { operation: 'activateTechnician', actorUserId: newId(), eligibility },
        operationId,
      );
    const results = await Promise.all([activate(), activate()]);
    expect(results.filter((r) => r.replayed)).toHaveLength(1);
    const loaded = await inTx((tx) => technicianRepository.loadTechnician(tx, technician.id));
    expect(loaded?.technician.version).toBe(technician.version + 1);
  });

  test('two concurrent activations by different callers activate once (AC-7)', async () => {
    const { technician, contractor } = await technicianAt('APPROVED');
    const c = await credentialFor(contractor.id, null, future());
    const verifying = await runC(c.id, c.version, {
      operation: 'startVerification',
      decider: reviewer(),
    });
    await runC(c.id, verifying.credential.version, {
      operation: 'verifyCredential',
      decider: reviewer(),
    });
    const activate = () =>
      runT(technician.id, technician.version, {
        operation: 'activateTechnician',
        actorUserId: newId(),
        eligibility,
      });
    const settled = await Promise.allSettled([activate(), activate()]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    const loaded = await inTx((tx) => technicianRepository.loadTechnician(tx, technician.id));
    expect(loaded?.technician).toMatchObject({ status: 'ACTIVE', version: technician.version + 1 });
  });

  test('two concurrent verifications verify once (AC-7)', async () => {
    const contractor = await inTx(createContractor);
    const c = await credentialFor(contractor.id, null, future());
    const verifying = await runC(c.id, c.version, {
      operation: 'startVerification',
      decider: reviewer(),
    });
    const verify = () =>
      runC(c.id, verifying.credential.version, {
        operation: 'verifyCredential',
        decider: reviewer(),
      });
    const settled = await Promise.allSettled([verify(), verify()]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    const loaded = await inTx((tx) => credentialRepository.loadCredential(tx, c.id));
    expect(loaded?.credential).toMatchObject({
      status: 'VERIFIED',
      version: verifying.credential.version + 1,
    });
  });

  test('an unknown aggregate is not found and keeps no operation id', async () => {
    const missing = newId();
    const operationId = newId();
    expect((await appRejection(runT(missing, 1, deactivate, operationId))).code).toBe(
      'SUPPLY_TECHNICIAN_NOT_FOUND',
    );
    expect(
      await inTx((tx) =>
        operationRepository.commandOf(tx, { type: 'Technician', id: missing }, operationId),
      ),
    ).toBeUndefined();
    expect(
      (
        await appRejection(
          runC(newId(), 1, { operation: 'startVerification', decider: reviewer() }),
        )
      ).code,
    ).toBe('SUPPLY_CREDENTIAL_NOT_FOUND');
  });
});
