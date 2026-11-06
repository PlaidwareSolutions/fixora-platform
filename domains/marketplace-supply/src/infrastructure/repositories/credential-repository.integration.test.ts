import * as testing from '@fixora/platform-database/testing';
import { type Database, type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { CredentialState, NewCredential } from '../../domain/aggregates/model.js';
import { credentialRepository as repository } from './credential-repository.js';
import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  constraintOf,
  createContractor,
  createTechnician,
  newId,
  openTestDatabase,
  rejection,
} from './supply.test-support.js';

const submittedAt = new Date('2026-11-01T12:00:00.000Z');
const expiresAt = new Date('2027-11-01T12:00:00.000Z');
const license = {
  licenseNumber: 'FIXTURE-1',
  issuingAuthority: 'Fixture Board',
  jurisdiction: 'US-TX',
  tradeId: null,
} as const;
const insurance = {
  carrierName: 'Fixture Carrier',
  policyNumber: 'P-1',
  effectiveAt: submittedAt,
} as const;

describe('FIX-SUP-001 AC-3, AC-4, AC-7: credentials and evidence', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);
  const create = (input: NewCredential) => inTx((tx) => repository.createCredential(tx, input));
  const base = { credentialCode: 'FIXTURE_CODE', submittedAt, expiresAt };

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('a technician licence and a contractor insurance policy are stored with their detail', async () => {
    const { contractor, technician } = await inTx((tx) => createTechnician(tx));
    const held = await create({
      ...base,
      contractorId: contractor.id,
      technicianId: technician.id,
      kind: 'LICENSE',
      license,
    });
    expect(held.credential.status).toBe('SUBMITTED');
    expect(held.license).toEqual(license);
    expect(held.insurance).toBeNull();
    const policy = await create({
      ...base,
      contractorId: contractor.id,
      kind: 'INSURANCE',
      insurance,
    });
    expect(policy.insurance).toEqual(insurance);
    const loaded = await inTx((tx) => repository.loadCredential(tx, policy.credential.id));
    expect(loaded?.insurance).toEqual(insurance);
    const forTechnician = await inTx((tx) =>
      repository.listCredentialsForTechnician(tx, technician.id),
    );
    expect(forTechnician.map((c) => c.id)).toEqual([held.credential.id]);
    const forContractor = await inTx((tx) =>
      repository.listCredentialsForContractor(tx, contractor.id),
    );
    expect(forContractor.map((c) => c.id)).toEqual([policy.credential.id]);
  });

  test('AC-3: a technician credential cannot name another contractor', async () => {
    const { technician } = await inTx((tx) => createTechnician(tx));
    const other = await inTx(createContractor);
    const error = await rejection(
      create({ ...base, contractorId: other.id, technicianId: technician.id, kind: 'OTHER' }),
    );
    expect(constraintOf(error)).toBe('credentials_technician_fkey');
  });

  test('AC-3: insurance is held by a contractor only', async () => {
    const { contractor, technician } = await inTx((tx) => createTechnician(tx));
    const error = await rejection(
      create({
        ...base,
        contractorId: contractor.id,
        technicianId: technician.id,
        kind: 'INSURANCE',
        insurance,
      }),
    );
    expect(constraintOf(error)).toBe('credentials_insurance_holder_check');
  });

  test('a detail row can only sit on a credential of its kind', async () => {
    const contractor = await inTx(createContractor);
    const other = await create({ ...base, contractorId: contractor.id, kind: 'OTHER' });
    const error = await rejection(
      inTx((tx) =>
        tx.query(
          `INSERT INTO supply.licenses (credential_id, license_number, issuing_authority, jurisdiction)
           VALUES ($1, 'x', 'y', 'US-TX')`,
          [other.credential.id],
        ),
      ),
    );
    expect(constraintOf(error)).toBe('licenses_credential_fkey');
  });

  test('the holder and the kind of a credential are fixed once it exists', async () => {
    const { contractor, technician } = await inTx((tx) => createTechnician(tx));
    const other = await inTx(createContractor);
    const held = await create({
      ...base,
      contractorId: contractor.id,
      technicianId: technician.id,
      kind: 'OTHER',
    });
    const own = await create({ ...base, contractorId: contractor.id, kind: 'OTHER' });
    const change = (id: string, assignment: string, params: string[] = []) =>
      rejection(
        inTx((tx) =>
          tx.query(`UPDATE supply.credentials SET ${assignment} WHERE id = $1`, [id, ...params]),
        ),
      );
    expect(constraintOf(await change(held.credential.id, 'technician_id = NULL'))).toBe(
      'credentials_holder_fixed',
    );
    expect(constraintOf(await change(own.credential.id, `kind = 'INSURANCE'`))).toBe(
      'credentials_holder_fixed',
    );
    expect(constraintOf(await change(own.credential.id, 'contractor_id = $2', [other.id]))).toBe(
      'credentials_holder_fixed',
    );
  });

  test('the code, the submitted time and the dates of a credential are fixed once it exists', async () => {
    const contractor = await inTx(createContractor);
    const held = await create({ ...base, contractorId: contractor.id, kind: 'OTHER' });
    const change = (assignment: string, params: Date[] = []) =>
      rejection(
        inTx((tx) =>
          tx.query(`UPDATE supply.credentials SET ${assignment} WHERE id = $1`, [
            held.credential.id,
            ...params,
          ]),
        ),
      );
    for (const [assignment, params] of [
      [`credential_code = 'OTHER_CODE'`, []],
      ['expires_at = $2', [new Date('2099-01-01T00:00:00.000Z')]],
      ['expires_at = NULL', []],
      ['issued_at = $2', [new Date('2026-01-01T00:00:00.000Z')]],
      ['submitted_at = $2', [new Date('2026-01-01T00:00:00.000Z')]],
    ] as const) {
      expect(constraintOf(await change(assignment, [...params])), assignment).toBe(
        'credentials_code_dates_fixed',
      );
    }
    const unchanged = await inTx((tx) => repository.loadCredential(tx, held.credential.id));
    expect(unchanged?.credential).toMatchObject({
      credentialCode: 'FIXTURE_CODE',
      expiresAt,
      issuedAt: null,
      submittedAt,
    });
  });

  describe('compare-and-set and the decided columns', () => {
    const state = (id: string, fields: Partial<CredentialState> = {}): CredentialState => ({
      id,
      status: 'VERIFYING',
      decidedAt: null,
      decidedByUserId: null,
      decisionReasonCode: null,
      version: 1,
      ...fields,
    });

    test('a save bumps the version; a stale one is VERSION_CONFLICT; a missing one is not found', async () => {
      const contractor = await inTx(createContractor);
      const { credential } = await create({ ...base, contractorId: contractor.id, kind: 'OTHER' });
      const saved = await inTx((tx) => repository.saveCredential(tx, state(credential.id)));
      expect(saved).toMatchObject({ status: 'VERIFYING', version: 2 });
      expect(
        (await appRejection(inTx((tx) => repository.saveCredential(tx, state(credential.id)))))
          .code,
      ).toBe(VERSION_CONFLICT.code);
      expect(
        (await appRejection(inTx((tx) => repository.saveCredential(tx, state(newId()))))).code,
      ).toBe('SUPPLY_CREDENTIAL_NOT_FOUND');
    });

    test('a decided state needs a decider, and a verified one an expiry', async () => {
      const contractor = await inTx(createContractor);
      const { credential } = await create({
        ...base,
        contractorId: contractor.id,
        kind: 'OTHER',
        expiresAt: null,
      });
      const undecided = await rejection(
        inTx((tx) =>
          repository.saveCredential(
            tx,
            state(credential.id, { status: 'REJECTED' }),
          ),
        ),
      );
      expect(constraintOf(undecided)).toBe('credentials_decided_status_check');
      const noExpiry = await rejection(
        inTx((tx) =>
          repository.saveCredential(
            tx,
            state(credential.id, {
              status: 'VERIFIED',
              decidedAt: submittedAt,
              decidedByUserId: newId(),
            }),
          ),
        ),
      );
      expect(constraintOf(noExpiry)).toBe('credentials_verified_expiry_check');
      const half = await rejection(
        inTx((tx) =>
          repository.saveCredential(tx, state(credential.id, { decidedAt: submittedAt })),
        ),
      );
      expect(constraintOf(half)).toBe('credentials_decision_check');
    });
  });

  describe('evidence objects (AC-4)', () => {
    const object = (credentialId: string) => ({
      credentialId,
      bucket: 'fixora-test-private',
      contentType: 'application/pdf',
      sizeBytes: 2048,
      uploadedBy: newId(),
    });

    test('metadata is stored under the holder prefix, RESTRICTED, undecided retention, unverified', async () => {
      const { contractor, technician } = await inTx((tx) => createTechnician(tx));
      const held = await create({
        ...base,
        contractorId: contractor.id,
        technicianId: technician.id,
        kind: 'OTHER',
      });
      const stored = await inTx((tx) => repository.addEvidence(tx, object(held.credential.id)));
      expect(stored).toMatchObject({
        ownerDomain: 'marketplace-supply',
        ownerEntityType: 'Credential',
        ownerEntityId: held.credential.id,
        objectKey: `technicians/${technician.id}/credentials/${stored.id}`,
        classification: 'RESTRICTED',
        retentionPolicy: 'SUPPLY_RETENTION_UNDECIDED',
        deletionStatus: 'ACTIVE',
        processingStatus: 'PENDING_UPLOAD',
        uploadedAt: null,
        verifiedAt: null,
        sizeBytes: 2048,
      });
      const loaded = await inTx((tx) => repository.loadCredential(tx, held.credential.id));
      expect(loaded?.evidence.map((e) => e.id)).toEqual([stored.id]);
    });

    test('insurance evidence uses the contractor insurance prefix', async () => {
      const contractor = await inTx(createContractor);
      const policy = await create({
        ...base,
        contractorId: contractor.id,
        kind: 'INSURANCE',
        insurance,
      });
      const stored = await inTx((tx) => repository.addEvidence(tx, object(policy.credential.id)));
      expect(stored.objectKey).toBe(`contractors/${contractor.id}/insurance/${stored.id}`);
    });

    test('the guard refuses a key that does not match the holder, whatever the caller wrote', async () => {
      const contractor = await inTx(createContractor);
      const other = await inTx(createContractor);
      const held = await create({ ...base, contractorId: contractor.id, kind: 'OTHER' });
      const id = newId();
      const error = await rejection(
        inTx((tx) =>
          tx.query(
            `INSERT INTO supply.evidence_objects
               (id, owner_entity_id, bucket, object_key, content_type, size_bytes, uploaded_by)
             VALUES ($1, $2, 'fixora-test-private', $3, 'application/pdf', 1, $4)`,
            [id, held.credential.id, `contractors/${other.id}/credentials/${id}`, newId()],
          ),
        ),
      );
      expect(constraintOf(error)).toBe('evidence_objects_object_key_check');
    });

    test('the identity of an object is fixed, and an upload is confirmed explicitly', async () => {
      const contractor = await inTx(createContractor);
      const held = await create({ ...base, contractorId: contractor.id, kind: 'OTHER' });
      const stored = await inTx((tx) => repository.addEvidence(tx, object(held.credential.id)));
      const moved = await rejection(
        inTx((tx) =>
          tx.query(`UPDATE supply.evidence_objects SET bucket = 'fixora-other' WHERE id = $1`, [
            stored.id,
          ]),
        ),
      );
      expect(constraintOf(moved)).toBe('evidence_objects_identity_fixed');
      const early = await rejection(
        inTx((tx) =>
          tx.query('UPDATE supply.evidence_objects SET verified_at = now() WHERE id = $1', [
            stored.id,
          ]),
        ),
      );
      expect(constraintOf(early)).toBe('evidence_objects_verified_after_upload_check');
      const at = new Date('2026-11-02T12:00:00.000Z');
      const upload = { id: stored.id, uploadedAt: at, verifiedAt: at };
      const confirmed = await inTx((tx) => repository.confirmEvidenceUpload(tx, upload));
      expect(confirmed).toMatchObject({ processingStatus: 'UPLOADED', verifiedAt: at });
      const again = await appRejection(inTx((tx) => repository.confirmEvidenceUpload(tx, upload)));
      expect(again.code).toBe('SUPPLY_EVIDENCE_NOT_PENDING');
    });

    test('what was verified stays as verified, and a deleted object does not return', async () => {
      const contractor = await inTx(createContractor);
      const held = await create({ ...base, contractorId: contractor.id, kind: 'OTHER' });
      const stored = await inTx((tx) => repository.addEvidence(tx, object(held.credential.id)));
      const at = new Date('2026-11-02T12:00:00.000Z');
      await inTx((tx) =>
        repository.confirmEvidenceUpload(tx, { id: stored.id, uploadedAt: at, verifiedAt: at }),
      );
      const set = (assignment: string) =>
        inTx((tx) =>
          tx.query(`UPDATE supply.evidence_objects SET ${assignment} WHERE id = $1`, [stored.id]),
        );
      expect(constraintOf(await rejection(set('size_bytes = 1')))).toBe(
        'evidence_objects_verified_fixed',
      );
      expect(constraintOf(await rejection(set(`checksum = 'other'`)))).toBe(
        'evidence_objects_verified_fixed',
      );
      await set(`deletion_status = 'DELETED'`);
      expect(constraintOf(await rejection(set(`deletion_status = 'ACTIVE'`)))).toBe(
        'evidence_objects_deleted_final',
      );
    });

    test('only a pending active object can be confirmed, and order and identity are checked', async () => {
      const contractor = await inTx(createContractor);
      const held = await create({ ...base, contractorId: contractor.id, kind: 'OTHER' });
      const stored = await inTx((tx) => repository.addEvidence(tx, object(held.credential.id)));
      const at = new Date('2026-11-02T12:00:00.000Z');
      const early = new Date('2026-11-01T12:00:00.000Z');
      const backwards = { id: stored.id, uploadedAt: at, verifiedAt: early };
      expect(
        await rejection(inTx((tx) => repository.confirmEvidenceUpload(tx, backwards))),
      ).toBeInstanceOf(TypeError);
      await inTx((tx) =>
        tx.query(`UPDATE supply.evidence_objects SET deletion_status = 'DELETED' WHERE id = $1`, [
          stored.id,
        ]),
      );
      const upload = { id: stored.id, uploadedAt: at, verifiedAt: at };
      const deleted = await appRejection(
        inTx((tx) => repository.confirmEvidenceUpload(tx, upload)),
      );
      expect(deleted.code).toBe('SUPPLY_EVIDENCE_NOT_PENDING');
      const missing = { ...upload, id: newId() };
      const absent = await appRejection(
        inTx((tx) => repository.confirmEvidenceUpload(tx, missing)),
      );
      expect(absent.code).toBe('SUPPLY_EVIDENCE_NOT_FOUND');
    });

    test('evidence of a missing credential is not found', async () => {
      const error = await appRejection(inTx((tx) => repository.addEvidence(tx, object(newId()))));
      expect(error.code).toBe('SUPPLY_CREDENTIAL_NOT_FOUND');
    });
  });
});
