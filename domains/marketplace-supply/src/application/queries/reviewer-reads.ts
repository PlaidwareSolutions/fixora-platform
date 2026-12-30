import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { ObjectStore } from '@fixora/platform-storage';

import { toCredentialDto } from '../../domain/aggregates/dto.js';
import type {
  Credential,
  CredentialAggregate,
  EvidenceObject,
} from '../../domain/aggregates/model.js';
import {
  SUPPLY_CREDENTIAL_NOT_FOUND,
  SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW,
  SUPPLY_SELF_APPROVAL_REFUSED,
  SUPPLY_STORAGE_UNAVAILABLE,
  SUPPLY_TECHNICIAN_NOT_FOUND,
} from '../../domain/errors/supply-errors.js';
import { requireIndependentDecider } from '../../domain/state-machines/guards.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import type { CredentialStatus, TechnicianStatus } from '../../domain/value-objects/vocabulary.js';
import { reviewRepository } from '../../infrastructure/repositories/review-repository.js';
import {
  type SupplyRuntime,
  type UserActor,
  assertUserActor,
  auditActor,
  deciderFor,
} from '../commands/runtime.js';
import type {
  CredentialEvidenceItem,
  CredentialEvidenceResponse,
  CredentialTypedDetail,
  TechnicianActivationReviewResponse,
} from './dto.js';

/**
 * The reviewer's reads (FIX-SUP-007; outline H-2; FIX-SUP-002 H-1, FIX-SUP-004 H-5). Authorised at the
 * route by the staff key `credential.review.read` (ADR-0011 S5). Both read Supply's own rows only.
 */

/** The states a staff decision on a credential is open from (plan D-3): start, verify or reject. */
export const CREDENTIAL_REVIEW_STATUSES: readonly CredentialStatus[] = Object.freeze([
  'SUBMITTED',
  'VERIFYING',
]);

/**
 * The technician statuses a staff step is open for (plan D-4): the four confirmed steps and payment
 * readiness, the approval in `REVIEW`, and the activation of an `APPROVED` technician. `INVITED` and
 * `PROFILE_STARTED` wait for the technician; the rest are terminal or active.
 */
export const ACTIVATION_REVIEW_STATUSES: readonly TechnicianStatus[] = Object.freeze([
  'IDENTITY_PENDING',
  'DOCUMENTS_PENDING',
  'PAYMENT_PENDING',
  'TRAINING_PENDING',
  'SANDBOX_TEST',
  'REVIEW',
  'APPROVED',
]);

/**
 * The lifetime asked of a reviewer's read link: 300 seconds, Diagnosis's evidence lifetime (FIX-DIAG-002
 * M3), an engineering value, not a founder one. A store whose own lifetime is shorter shortens it.
 */
export const CREDENTIAL_EVIDENCE_LINK_SECONDS = 300;

/**
 * Signs with the lifetime above; a store that refuses it (a `TypeError`) signs with its own, shorter
 * one. Always as a download (`attachment`, review of 2026-11-28): a reviewer's browser saves the
 * stored document and never renders uploaded content from the storage origin.
 */
function signWithLifetime(store: ObjectStore, key: string) {
  try {
    return store.signRead({
      key,
      expiresInSeconds: CREDENTIAL_EVIDENCE_LINK_SECONDS,
      disposition: 'attachment',
    });
  } catch (error) {
    if (error instanceof TypeError) return store.signRead({ key, disposition: 'attachment' });
    throw error;
  }
}

/** The documents a reviewer may be given a link for: uploaded, verified by inspection, not deleted. */
function readableEvidence(evidence: readonly EvidenceObject[]): readonly EvidenceObject[] {
  return evidence.filter(
    (e) =>
      e.processingStatus === 'UPLOADED' && e.verifiedAt !== null && e.deletionStatus === 'ACTIVE',
  );
}

/**
 * The typed licence or policy detail of a credential, for the reviewer's read only (OD-SUP-007-01,
 * founder round 31, option A). RESTRICTED: returned into the response body and nowhere else.
 */
function toTypedDetail(found: CredentialAggregate): CredentialTypedDetail {
  return Object.freeze({
    license_number: found.license?.licenseNumber ?? null,
    issuing_authority: found.license?.issuingAuthority ?? null,
    jurisdiction: found.license?.jurisdiction ?? null,
    carrier_name: found.insurance?.carrierName ?? null,
    policy_number: found.insurance?.policyNumber ?? null,
  });
}

/** The typed detail of a read with no confirmed document: every field withheld. */
const NO_TYPED_DETAIL: CredentialTypedDetail = Object.freeze({
  license_number: null,
  issuing_authority: null,
  jurisdiction: null,
  carrier_name: null,
  policy_number: null,
});

/** The field names of the typed detail that carry a value, sorted: what the audit row records. */
function shownFieldNames(detail: CredentialTypedDetail): string[] {
  return Object.entries(detail)
    .filter(([, value]) => value !== null)
    .map(([field]) => field)
    .sort();
}

/**
 * Invariant 4 for the reader of the evidence, as for the person who decides on it: no member of the
 * company, not the technician the credential is about, no technician of the company; an unknown scope
 * is refused.
 */
async function requireIndependentReader(
  runtime: SupplyRuntime,
  tx: Transaction,
  actor: UserActor,
  credential: Credential,
): Promise<void> {
  const holder =
    credential.technicianId === null
      ? undefined
      : await runtime.technicians.loadTechnician(tx, credential.technicianId);
  if (credential.technicianId !== null && holder === undefined) {
    throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
  }
  requireIndependentDecider(
    await deciderFor(runtime, actor),
    {
      contractorId: credential.contractorId,
      technicianUserId: holder?.technician.userId ?? null,
    },
    'getCredentialEvidence',
  );
  if (await runtime.technicians.isTechnicianOf(tx, credential.contractorId, actor.userId)) {
    throw new AppError(SUPPLY_SELF_APPROVAL_REFUSED);
  }
}

export interface ReviewerReads {
  getCredentialEvidence(input: {
    readonly credentialId: string;
    readonly actor: UserActor;
  }): Promise<CredentialEvidenceResponse>;
  listTechnicianActivationReview(page: {
    readonly limit: number;
    readonly after?: string;
    readonly status?: TechnicianStatus;
  }): Promise<TechnicianActivationReviewResponse>;
}

export function createReviewerReads(
  runtime: SupplyRuntime,
  database: Pick<Database, 'transaction'>,
): ReviewerReads {
  const read = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => database.transaction(work);

  return Object.freeze<ReviewerReads>({
    /**
     * `GetCredentialEvidence` (plan D-2): load, refuse unless a store is composed and the credential is
     * under review, write the audit row, then sign one short-lived link per readable document. The
     * audit row is written in this read's transaction **before** any link exists, so no link leaves
     * without it; it names the credential, its status and a count, never a key or a link. The answer
     * also carries the typed licence or policy detail (OD-SUP-007-01); the audit row names the fields
     * shown, never their values.
     */
    getCredentialEvidence: (input) => {
      const actor = assertUserActor(input.actor, 'GetCredentialEvidence');
      return read(async (tx) => {
        const found = isUuid(input.credentialId)
          ? await runtime.credentials.loadCredential(tx, input.credentialId)
          : undefined;
        if (found === undefined) throw new AppError(SUPPLY_CREDENTIAL_NOT_FOUND);
        // G-OPSW-007-5: a person of the company does not read its papers as the reviewer; before the
        // audit row and before any link
        await requireIndependentReader(runtime, tx, actor, found.credential);
        const store = runtime.store;
        if (store === undefined) throw new AppError(SUPPLY_STORAGE_UNAVAILABLE);
        if (!CREDENTIAL_REVIEW_STATUSES.includes(found.credential.status)) {
          throw new AppError(SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW);
        }
        const documents = readableEvidence(found.evidence);
        // shown beside a document only: with no confirmed document, nothing typed is shown (lead
        // ruling of 2026-11-29 on OD-SUP-007-01, fail closed; the owner may reopen it)
        const typedDetail = documents.length === 0 ? NO_TYPED_DETAIL : toTypedDetail(found);
        await runtime.audit(tx, {
          actor: auditActor(actor),
          action: 'credential-evidence.read',
          resource: { type: 'credential', id: found.credential.id },
          after: {
            status: found.credential.status,
            evidence_count: documents.length,
            // the names of the RESTRICTED fields shown (OD-SUP-007-01), never a value
            typed_detail_fields: shownFieldNames(typedDetail),
          },
        });
        const evidence: CredentialEvidenceItem[] = documents.map((document) => {
          const signed = signWithLifetime(store, document.objectKey);
          return Object.freeze({
            evidence_id: document.id,
            content_type: document.contentType,
            size_bytes: document.sizeBytes,
            uploaded_at: document.uploadedAt?.toISOString() ?? null,
            read_url: signed.url.reveal(),
            expires_at: signed.expiresAt.toISOString(),
          });
        });
        return Object.freeze({
          credential: toCredentialDto(found.credential),
          typed_detail: typedDetail,
          evidence: Object.freeze(evidence),
        });
      });
    },

    /**
     * `ListTechnicianActivationReview`, the read model `TechnicianActivationReviewProjection` (plan
     * D-4): one page of the technicians a staff step is open for, each with its own credentials and
     * the count of its company's credentials under review. Three statements on one READ COMMITTED
     * transaction; nothing is decided or written.
     */
    listTechnicianActivationReview: (page) =>
      read(async (tx) => {
        const statuses = page.status === undefined ? ACTIVATION_REVIEW_STATUSES : [page.status];
        // one extra row tells whether another page exists
        const rows = await reviewRepository.listQueueTechnicians(tx, {
          statuses,
          limit: page.limit + 1,
          ...(page.after === undefined ? {} : { after: page.after }),
        });
        const shown = rows.slice(0, page.limit);
        const credentials = await reviewRepository.listTechnicianCredentials(
          tx,
          shown.map((row) => row.id),
        );
        const company = await reviewRepository.countCompanyCredentialsUnderReview(
          tx,
          shown.map((row) => row.contractorId),
        );
        const last = shown[shown.length - 1];
        return Object.freeze({
          items: Object.freeze(
            shown.map((row) =>
              Object.freeze({
                technician_id: row.id,
                contractor_id: row.contractorId,
                status: row.status,
                status_changed_at: row.statusChangedAt.toISOString(),
                created_at: row.createdAt.toISOString(),
                profile_started_at: row.profileStartedAt?.toISOString() ?? null,
                version: row.version,
                service_profile_approved: row.serviceProfileApproved,
                background_check_recorded: row.backgroundCheckRecorded,
                credentials: Object.freeze(
                  credentials
                    .filter((credential) => credential.technicianId === row.id)
                    .map((credential) =>
                      Object.freeze({
                        id: credential.id,
                        contractor_id: credential.contractorId,
                        technician_id: credential.technicianId,
                        kind: credential.kind,
                        credential_code: credential.credentialCode,
                        status: credential.status,
                        expires_at: credential.expiresAt?.toISOString() ?? null,
                        decision_reason_code: credential.decisionReasonCode,
                        version: credential.version,
                        evidence_count: credential.evidenceCount,
                      }),
                    ),
                ),
                contractor_credentials_under_review: company.get(row.contractorId) ?? 0,
              }),
            ),
          ),
          next_after: rows.length > page.limit && last !== undefined ? last.id : null,
        });
      }),
  });
}
