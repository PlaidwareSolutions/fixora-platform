import { randomUUID } from 'node:crypto';

import { type QueryRow, type Transaction, versionedUpdate } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  Credential,
  CredentialAggregate,
  CredentialRepository,
  CredentialState,
  EvidenceObject,
  EvidenceUpload,
  InsuranceDetail,
  LicenseDetail,
  NewCredential,
  NewEvidenceObject,
} from '../../domain/aggregates/model.js';
import {
  SUPPLY_CREDENTIAL_NOT_FOUND,
  SUPPLY_EVIDENCE_NOT_FOUND,
  SUPPLY_EVIDENCE_NOT_PENDING,
} from '../../domain/errors/supply-errors.js';
import {
  assertThat,
  isBucket,
  isCode,
  isContentType,
  isDate,
  isJurisdiction,
  isRecord,
  isSizeBytes,
  isText,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { evidenceObjectKey } from '../../domain/value-objects/evidence-key.js';
import {
  type CredentialKind,
  type CredentialStatus,
  type EvidenceDeletionStatus,
  type EvidenceProcessingStatus,
  type EvidenceRetentionPolicy,
  isCredentialKind,
  isCredentialStatus,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, translateWriteFailure, write } from './sql.js';

/**
 * The Credential repository (FIX-SUP-001 decisions D-5 to D-7, D-16): one state holder for a
 * licence, an insurance policy or another credential, saved by compare-and-set; the states are
 * stored, the moves between them are FIX-SUP-003's. Licence and policy numbers are RESTRICTED and
 * never logged. Evidence rows hold metadata only: the object lives in private R2.
 */

const COLUMNS = `id, contractor_id, technician_id, kind, credential_code, status, status_changed_at,
  submitted_at, issued_at, expires_at, decided_at, decided_by_user_id, decision_reason_code, version,
  created_at, updated_at`;
const EVIDENCE_COLUMNS = `id, owner_domain, owner_entity_type, owner_entity_id, bucket, object_key,
  content_type, size_bytes, checksum, classification, retention_policy, deletion_status, uploaded_by,
  uploaded_at, verified_at, processing_status`;

interface CredentialRow extends QueryRow {
  readonly id: string;
  readonly contractor_id: string;
  readonly technician_id: string | null;
  readonly kind: CredentialKind;
  readonly credential_code: string;
  readonly status: CredentialStatus;
  readonly status_changed_at: Date;
  readonly submitted_at: Date;
  readonly issued_at: Date | null;
  readonly expires_at: Date | null;
  readonly decided_at: Date | null;
  readonly decided_by_user_id: string | null;
  readonly decision_reason_code: string | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface LicenseRow extends QueryRow {
  readonly license_number: string;
  readonly issuing_authority: string;
  readonly jurisdiction: string;
  readonly trade_id: string | null;
}

interface InsuranceRow extends QueryRow {
  readonly carrier_name: string;
  readonly policy_number: string;
  readonly effective_at: Date;
}

interface EvidenceRow extends QueryRow {
  readonly id: string;
  readonly owner_domain: string;
  readonly owner_entity_type: string;
  readonly owner_entity_id: string;
  readonly bucket: string;
  readonly object_key: string;
  readonly content_type: string;
  readonly size_bytes: string | number;
  readonly checksum: string | null;
  readonly classification: 'RESTRICTED';
  readonly retention_policy: EvidenceRetentionPolicy;
  readonly deletion_status: EvidenceDeletionStatus;
  readonly uploaded_by: string;
  readonly uploaded_at: Date | null;
  readonly verified_at: Date | null;
  readonly processing_status: EvidenceProcessingStatus;
}

const toCredential = (row: CredentialRow): Credential =>
  Object.freeze({
    id: row.id,
    contractorId: row.contractor_id,
    technicianId: row.technician_id,
    kind: row.kind,
    credentialCode: row.credential_code,
    status: row.status,
    statusChangedAt: row.status_changed_at,
    submittedAt: row.submitted_at,
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
    decidedAt: row.decided_at,
    decidedByUserId: row.decided_by_user_id,
    decisionReasonCode: row.decision_reason_code,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toEvidence = (row: EvidenceRow): EvidenceObject =>
  Object.freeze({
    id: row.id,
    ownerDomain: row.owner_domain,
    ownerEntityType: row.owner_entity_type,
    ownerEntityId: row.owner_entity_id,
    bucket: row.bucket,
    objectKey: row.object_key,
    contentType: row.content_type,
    sizeBytes: Number(row.size_bytes),
    checksum: row.checksum,
    classification: row.classification,
    retentionPolicy: row.retention_policy,
    deletionStatus: row.deletion_status,
    uploadedBy: row.uploaded_by,
    uploadedAt: row.uploaded_at,
    verifiedAt: row.verified_at,
    processingStatus: row.processing_status,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM supply.credentials WHERE id = $1`;
const UPDATE_SQL = `UPDATE supply.credentials SET status = $2, issued_at = $3, expires_at = $4,
  decided_at = $5, decided_by_user_id = $6, decision_reason_code = $7,
  status_changed_at = CASE WHEN status = $2 THEN status_changed_at ELSE now() END,
  updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $8 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM supply.credentials WHERE id = $1';

function assertLicense(value: LicenseDetail, operation: string): void {
  assertThat(isRecord(value), operation, 'license', 'an object');
  assertThat(isText(value.licenseNumber, 128), operation, 'licenseNumber', 'short text');
  assertThat(isText(value.issuingAuthority, 200), operation, 'issuingAuthority', 'short text');
  assertThat(isJurisdiction(value.jurisdiction), operation, 'jurisdiction', 'an ISO 3166-2 code');
  assertThat(
    value.tradeId === null || isUuid(value.tradeId),
    operation,
    'tradeId',
    'a uuid or null',
  );
}

function assertInsurance(value: InsuranceDetail, operation: string): void {
  assertThat(isRecord(value), operation, 'insurance', 'an object');
  assertThat(isText(value.carrierName, 200), operation, 'carrierName', 'short text');
  assertThat(isText(value.policyNumber, 128), operation, 'policyNumber', 'short text');
  assertThat(isDate(value.effectiveAt), operation, 'effectiveAt', 'a Date');
}

const optionalDate = (value: unknown): boolean => value === null || isDate(value);

async function loadDetails(tx: Transaction, credential: Credential): Promise<CredentialAggregate> {
  let license: LicenseDetail | null = null;
  let insurance: InsuranceDetail | null = null;
  if (credential.kind === 'LICENSE') {
    const row = (
      await tx.query<LicenseRow>(
        `SELECT license_number, issuing_authority, jurisdiction, trade_id FROM supply.licenses
         WHERE credential_id = $1`,
        [credential.id],
      )
    ).rows[0];
    if (row !== undefined) {
      license = Object.freeze({
        licenseNumber: row.license_number,
        issuingAuthority: row.issuing_authority,
        jurisdiction: row.jurisdiction,
        tradeId: row.trade_id,
      });
    }
  }
  if (credential.kind === 'INSURANCE') {
    const row = (
      await tx.query<InsuranceRow>(
        `SELECT carrier_name, policy_number, effective_at FROM supply.insurance_policies
         WHERE credential_id = $1`,
        [credential.id],
      )
    ).rows[0];
    if (row !== undefined) {
      insurance = Object.freeze({
        carrierName: row.carrier_name,
        policyNumber: row.policy_number,
        effectiveAt: row.effective_at,
      });
    }
  }
  const evidence = await tx.query<EvidenceRow>(
    `SELECT ${EVIDENCE_COLUMNS} FROM supply.evidence_objects WHERE owner_entity_id = $1
     ORDER BY created_at, id`,
    [credential.id],
  );
  return Object.freeze({
    credential,
    license,
    insurance,
    evidence: Object.freeze(evidence.rows.map(toEvidence)),
  });
}

export function createCredentialRepository(): CredentialRepository {
  return Object.freeze<CredentialRepository>({
    async createCredential(tx: Transaction, input: NewCredential): Promise<CredentialAggregate> {
      const operation = 'createCredential';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      const technicianId = input.technicianId ?? null;
      const issuedAt = input.issuedAt ?? null;
      const expiresAt = input.expiresAt ?? null;
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.contractorId), operation, 'contractorId', 'a lowercase uuid');
      assertThat(
        technicianId === null || isUuid(technicianId),
        operation,
        'technicianId',
        'a uuid or null',
      );
      assertThat(isCredentialKind(input.kind), operation, 'kind', 'a known kind');
      assertThat(isCode(input.credentialCode), operation, 'credentialCode', 'an upper-case code');
      assertThat(isDate(input.submittedAt), operation, 'submittedAt', 'a Date');
      assertThat(optionalDate(issuedAt), operation, 'issuedAt', 'a Date or null');
      assertThat(optionalDate(expiresAt), operation, 'expiresAt', 'a Date or null');
      if (input.kind === 'LICENSE') assertLicense(input.license, operation);
      if (input.kind === 'INSURANCE') assertInsurance(input.insurance, operation);
      const { rows } = await write<CredentialRow>(
        tx,
        `INSERT INTO supply.credentials
           (id, contractor_id, technician_id, kind, credential_code, submitted_at, issued_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
        [
          id,
          input.contractorId,
          technicianId,
          input.kind,
          input.credentialCode,
          input.submittedAt,
          issuedAt,
          expiresAt,
        ],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      if (input.kind === 'LICENSE') {
        await write(
          tx,
          `INSERT INTO supply.licenses
             (credential_id, license_number, issuing_authority, jurisdiction, trade_id)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            id,
            input.license.licenseNumber,
            input.license.issuingAuthority,
            input.license.jurisdiction,
            input.license.tradeId,
          ],
        );
      }
      if (input.kind === 'INSURANCE') {
        await write(
          tx,
          `INSERT INTO supply.insurance_policies
             (credential_id, carrier_name, policy_number, effective_at)
           VALUES ($1, $2, $3, $4)`,
          [
            id,
            input.insurance.carrierName,
            input.insurance.policyNumber,
            input.insurance.effectiveAt,
          ],
        );
      }
      return loadDetails(tx, toCredential(row));
    },

    async loadCredential(tx: Transaction, id: string): Promise<CredentialAggregate | undefined> {
      assertTransaction(tx, 'loadCredential');
      assertThat(isUuid(id), 'loadCredential', 'id', 'a lowercase uuid');
      const row = (await tx.query<CredentialRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : loadDetails(tx, toCredential(row));
    },

    async listCredentialsForTechnician(tx: Transaction, technicianId: string) {
      const operation = 'listCredentialsForTechnician';
      assertTransaction(tx, operation);
      assertThat(isUuid(technicianId), operation, 'technicianId', 'a lowercase uuid');
      const { rows } = await tx.query<CredentialRow>(
        `SELECT ${COLUMNS} FROM supply.credentials WHERE technician_id = $1
         ORDER BY submitted_at, id`,
        [technicianId],
      );
      return Object.freeze(rows.map(toCredential));
    },

    async listCredentialsForContractor(tx: Transaction, contractorId: string) {
      const operation = 'listCredentialsForContractor';
      assertTransaction(tx, operation);
      assertThat(isUuid(contractorId), operation, 'contractorId', 'a lowercase uuid');
      const { rows } = await tx.query<CredentialRow>(
        `SELECT ${COLUMNS} FROM supply.credentials
         WHERE contractor_id = $1 AND technician_id IS NULL ORDER BY submitted_at, id`,
        [contractorId],
      );
      return Object.freeze(rows.map(toCredential));
    },

    async saveCredential(tx: Transaction, next: CredentialState): Promise<Credential> {
      const operation = 'saveCredential';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(next.version), operation, 'version', 'a positive integer');
      assertThat(isCredentialStatus(next.status), operation, 'status', 'a known status');
      assertThat(optionalDate(next.issuedAt), operation, 'issuedAt', 'a Date or null');
      assertThat(optionalDate(next.expiresAt), operation, 'expiresAt', 'a Date or null');
      assertThat(optionalDate(next.decidedAt), operation, 'decidedAt', 'a Date or null');
      assertThat(
        next.decidedByUserId === null || isUuid(next.decidedByUserId),
        operation,
        'decidedByUserId',
        'a uuid or null',
      );
      assertThat(
        next.decisionReasonCode === null || isCode(next.decisionReasonCode),
        operation,
        'decisionReasonCode',
        'an upper-case code or null',
      );
      let outcome;
      try {
        outcome = await versionedUpdate(tx, {
          update: {
            sql: UPDATE_SQL,
            params: [
              next.id,
              next.status,
              next.issuedAt,
              next.expiresAt,
              next.decidedAt,
              next.decidedByUserId,
              next.decisionReasonCode,
              next.version,
            ],
          },
          current: { sql: SELECT_VERSION_SQL, params: [next.id] },
        });
      } catch (error) {
        throw translateWriteFailure(error);
      }
      if (outcome.outcome === 'not-found') throw new AppError(SUPPLY_CREDENTIAL_NOT_FOUND);
      const row = (await tx.query<CredentialRow>(SELECT_SQL, [next.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toCredential(row);
    },

    async addEvidence(tx: Transaction, input: NewEvidenceObject): Promise<EvidenceObject> {
      const operation = 'addEvidence';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      const checksum = input.checksum ?? null;
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.credentialId), operation, 'credentialId', 'a lowercase uuid');
      assertThat(isBucket(input.bucket), operation, 'bucket', 'a bucket name');
      assertThat(isContentType(input.contentType), operation, 'contentType', 'a media type');
      assertThat(isSizeBytes(input.sizeBytes), operation, 'sizeBytes', 'a positive integer');
      assertThat(
        checksum === null || isText(checksum, 256),
        operation,
        'checksum',
        'text of 1 to 256 characters or null',
      );
      assertThat(isUuid(input.uploadedBy), operation, 'uploadedBy', 'a lowercase uuid');
      const holder = (await tx.query<CredentialRow>(SELECT_SQL, [input.credentialId])).rows[0];
      if (holder === undefined) throw new AppError(SUPPLY_CREDENTIAL_NOT_FOUND);
      const objectKey = evidenceObjectKey(
        {
          contractorId: holder.contractor_id,
          technicianId: holder.technician_id,
          kind: holder.kind,
        },
        id,
      );
      const { rows } = await write<EvidenceRow>(
        tx,
        `INSERT INTO supply.evidence_objects
           (id, owner_entity_id, bucket, object_key, content_type, size_bytes, checksum, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${EVIDENCE_COLUMNS}`,
        [
          id,
          input.credentialId,
          input.bucket,
          objectKey,
          input.contentType,
          input.sizeBytes,
          checksum,
          input.uploadedBy,
        ],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      return toEvidence(row);
    },

    async confirmEvidenceUpload(tx: Transaction, input: EvidenceUpload): Promise<EvidenceObject> {
      const operation = 'confirmEvidenceUpload';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.id), operation, 'id', 'a lowercase uuid');
      assertThat(isDate(input.uploadedAt), operation, 'uploadedAt', 'a Date');
      assertThat(isDate(input.verifiedAt), operation, 'verifiedAt', 'a Date');
      assertThat(
        input.verifiedAt.getTime() >= input.uploadedAt.getTime(),
        operation,
        'verifiedAt',
        'not before uploadedAt',
      );
      const { rows } = await write<EvidenceRow>(
        tx,
        `UPDATE supply.evidence_objects SET uploaded_at = $2, verified_at = $3,
           processing_status = 'UPLOADED', updated_at = now()
         WHERE id = $1 AND processing_status = 'PENDING_UPLOAD' AND deletion_status = 'ACTIVE'
         RETURNING ${EVIDENCE_COLUMNS}`,
        [input.id, input.uploadedAt, input.verifiedAt],
      );
      const row = rows[0];
      if (row !== undefined) return toEvidence(row);
      const present = await tx.query('SELECT id FROM supply.evidence_objects WHERE id = $1', [
        input.id,
      ]);
      throw new AppError(
        present.rows.length === 0 ? SUPPLY_EVIDENCE_NOT_FOUND : SUPPLY_EVIDENCE_NOT_PENDING,
      );
    },
  });
}

export const credentialRepository: CredentialRepository = createCredentialRepository();
