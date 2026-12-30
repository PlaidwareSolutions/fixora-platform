import type { Transaction } from '@fixora/platform-database';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import { AppError } from '@fixora/platform-errors';
import { verifyUpload } from '@fixora/platform-storage';

import { type CredentialDto, toCredentialDto } from '../../domain/aggregates/dto.js';
import type {
  Credential,
  CredentialAggregate,
  NewCredential,
} from '../../domain/aggregates/model.js';
import {
  SUPPLY_CREDENTIAL_CODE_IS_NUMBER,
  SUPPLY_CREDENTIAL_HOLDER_INVALID,
  SUPPLY_CREDENTIAL_NOT_FOUND,
  SUPPLY_EVIDENCE_LIMITS_NOT_SET,
  SUPPLY_EVIDENCE_LIMIT_EXCEEDED,
  SUPPLY_EVIDENCE_MISMATCH,
  SUPPLY_EVIDENCE_NOT_FOUND,
  SUPPLY_EVIDENCE_SLOTS_FULL,
  SUPPLY_EVIDENCE_NOT_PENDING,
  SUPPLY_EVIDENCE_NOT_UPLOADED,
  SUPPLY_IDEMPOTENCY_MISMATCH,
  SUPPLY_INVALID_STATE_TRANSITION,
  SUPPLY_REFERENCE_UNKNOWN,
  SUPPLY_STORAGE_UNAVAILABLE,
  SUPPLY_TECHNICIAN_NOT_FOUND,
} from '../../domain/errors/supply-errors.js';
import type { CredentialCommand } from './transition-service.js';
import {
  credentialTarget,
  type CredentialOperation,
} from '../../domain/state-machines/transitions.js';
import {
  isCode,
  isContentType,
  isDate,
  isJurisdiction,
  isSizeBytes,
  isText,
} from '../../domain/value-objects/checks.js';
import { evidenceObjectKey } from '../../domain/value-objects/evidence-key.js';
import { CREDENTIAL_REJECTION_REASONS } from '../../domain/value-objects/staff-reasons.js';
import {
  credentialRejectedEvent,
  credentialSubmittedEvent,
  credentialVerifiedEvent,
  insuranceRecordedEvent,
} from './supply-events.js';
import type { EventContext } from './supply-events.js';
import type { EvidenceStatusResponse, EvidenceUploadResponse } from '../queries/dto.js';
import {
  type CommandResult,
  type SupplyRuntime,
  type UserActor,
  assertUserActor,
  auditActor,
  deciderFor,
  eventContext,
  expectedVersionOf,
  observed,
  publishEvents,
  readBody,
  readId,
  readReasonCode,
  requestInvalid,
  staleVersion,
  refuseNewlyChosenRetired,
} from './runtime.js';

/**
 * The credential commands (FIX-SUP-002 decisions D10 to D15). Credential data is restricted
 * (specification section 18): the audit rows and logs carry the kind, the code and the status, never
 * a licence number, a policy number, a carrier or an object key. A renewal is a new credential.
 */

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

function optionalInstant(value: unknown, field: string): Date | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !ISO.test(value)) throw requestInvalid([field]);
  const date = new Date(value);
  if (!isDate(date)) throw requestInvalid([field]);
  return date;
}

function requiredInstant(value: unknown, field: string): Date {
  const date = optionalInstant(value, field);
  if (date === null) throw requestInvalid([field]);
  return date;
}

export interface SubmitCredentialInput {
  readonly actor: UserActor;
  readonly operationId: string;
  /** The holder: one technician of the contractor, or the contractor itself. Never from the body. */
  readonly holder: { readonly technicianId: string } | { readonly contractorId: string };
  readonly body: unknown;
}

function sameHolder(existing: Credential, contractorId: string, technicianId: string | null) {
  return existing.contractorId === contractorId && existing.technicianId === technicianId;
}

async function createCredential(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: SubmitCredentialInput,
  name: string,
  build: (
    body: Readonly<Record<string, unknown>>,
    holder: { contractorId: string; technicianId: string | null },
  ) => NewCredential,
  allowed: readonly string[],
  action: string,
  insurance = false,
): Promise<CommandResult<CredentialDto>> {
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, undefined, async () => {
    const body = readBody(input.body, allowed);
    const id = readId(input.operationId, 'operation_id');
    let contractorId: string;
    let technicianId: string | null = null;
    if ('technicianId' in input.holder) {
      technicianId = input.holder.technicianId;
      const technician = await runtime.technicians.loadTechnician(tx, technicianId);
      if (technician === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
      contractorId = technician.technician.contractorId;
    } else {
      contractorId = input.holder.contractorId;
      if ((await runtime.contractors.loadContractor(tx, contractorId)) === undefined) {
        throw new AppError(SUPPLY_CREDENTIAL_NOT_FOUND);
      }
    }
    const next: NewCredential = { ...build(body, { contractorId, technicianId }), id };
    const existing = await runtime.credentials.loadCredential(tx, id);
    if (existing !== undefined) {
      if (
        !sameHolder(existing.credential, contractorId, technicianId) ||
        existing.credential.kind !== next.kind ||
        existing.credential.credentialCode !== next.credentialCode
      ) {
        throw new AppError(SUPPLY_IDEMPOTENCY_MISMATCH);
      }
      return {
        outcome: 'unchanged',
        aggregateId: id,
        data: toCredentialDto(existing.credential),
      };
    }
    if (next.kind === 'LICENSE' && next.license.tradeId !== null) {
      const known = await runtime.app.existingTradeIds(tx, [next.license.tradeId]);
      if (!known.has(next.license.tradeId)) {
        throw new AppError(SUPPLY_REFERENCE_UNKNOWN, { details: { fields: ['trade_id'] } });
      }
      // FIX-SUP-007: a new credential is a new record, so a retired trade is never its trade
      await refuseNewlyChosenRetired(runtime, tx, {
        kind: 'trade',
        ids: [next.license.tradeId],
        kept: [],
        field: 'trade_id',
      });
    }
    const created = await runtime.credentials.createCredential(tx, next);
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action,
      resource: { type: 'credential', id },
      after: {
        kind: created.credential.kind,
        credential_code: created.credential.credentialCode,
        status: created.credential.status,
        held_by: technicianId === null ? 'contractor' : 'technician',
      },
    });
    const context = eventContext(actor, created.credential.createdAt);
    await publishEvents(runtime, tx, [
      credentialSubmittedEvent(context, created.credential),
      ...(insurance && created.insurance !== null
        ? [insuranceRecordedEvent(context, created.credential, created.insurance)]
        : []),
    ]);
    return { outcome: 'created', aggregateId: id, data: toCredentialDto(created.credential) };
  });
}

/** Case-insensitive, ignoring spaces, dashes and underscores: `TX-1234` and `tx 1234` are one number. */
const squash = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * M-1: the code travels in events, the number must not. A code equal to the licence or policy number
 * of the same body is refused with a stable code (the numbers themselves are never echoed).
 */
export function assertCodeIsNotNumber(code: string, number: unknown): void {
  if (typeof number === 'string' && squash(number) !== '' && squash(number) === squash(code)) {
    throw new AppError(SUPPLY_CREDENTIAL_CODE_IS_NUMBER);
  }
}

function readCommon(body: Readonly<Record<string, unknown>>) {
  if (!isCode(body.credential_code)) throw requestInvalid(['credential_code']);
  const issuedAt = optionalInstant(body.issued_at, 'issued_at');
  const expiresAt = optionalInstant(body.expires_at, 'expires_at');
  if (issuedAt !== null && expiresAt !== null && expiresAt.getTime() <= issuedAt.getTime()) {
    throw requestInvalid(['expires_at']);
  }
  return { credentialCode: body.credential_code, issuedAt, expiresAt };
}

/**
 * `SubmitCredential`: a licence or another credential, held by a technician or by the contractor.
 * Insurance has its own command and is contractor-held only (specification amendment of
 * 2026-11-06). The credential starts `SUBMITTED`; nothing here verifies it.
 */
export function submitCredential(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: SubmitCredentialInput,
): Promise<CommandResult<CredentialDto>> {
  return createCredential(
    runtime,
    tx,
    input,
    'SubmitCredential',
    (body, holder) => {
      const common = readCommon(body);
      const base = {
        contractorId: holder.contractorId,
        technicianId: holder.technicianId,
        credentialCode: common.credentialCode,
        submittedAt: runtime.clock(),
        issuedAt: common.issuedAt,
        expiresAt: common.expiresAt,
      };
      if (body.kind === 'OTHER') {
        if (body.license !== undefined) throw requestInvalid(['license']);
        return { ...base, kind: 'OTHER' };
      }
      if (body.kind !== 'LICENSE') throw requestInvalid(['kind']);
      const license = body.license;
      if (typeof license !== 'object' || license === null || Array.isArray(license)) {
        throw requestInvalid(['license']);
      }
      const detail = license as Record<string, unknown>;
      if (
        Object.keys(detail).some(
          (key) =>
            !['license_number', 'issuing_authority', 'jurisdiction', 'trade_id'].includes(key),
        )
      ) {
        throw requestInvalid(['license']);
      }
      const number = detail.license_number;
      if (
        typeof number !== 'string' ||
        number.length < 1 ||
        number.length > 128 ||
        // eslint-disable-next-line no-control-regex
        /[\u0000-\u001f\u007f-\u009f]/.test(number)
      ) {
        throw requestInvalid(['license']);
      }
      if (!isText(detail.issuing_authority, 200) || !isJurisdiction(detail.jurisdiction)) {
        throw requestInvalid(['license']);
      }
      assertCodeIsNotNumber(common.credentialCode, number);
      const tradeId = detail.trade_id ?? null;
      if (tradeId !== null && (typeof tradeId !== 'string' || !isUuidText(tradeId))) {
        throw requestInvalid(['license']);
      }
      return {
        ...base,
        kind: 'LICENSE',
        license: {
          licenseNumber: number,
          issuingAuthority: detail.issuing_authority,
          jurisdiction: detail.jurisdiction,
          tradeId,
        },
      };
    },
    ['credential_code', 'kind', 'issued_at', 'expires_at', 'license'],
    'credential.submit',
  );
}

const isUuidText = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

/** `RecordInsurance`: an insurance credential, held by the contractor only. */
export function recordInsurance(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: SubmitCredentialInput,
): Promise<CommandResult<CredentialDto>> {
  if ('technicianId' in input.holder) {
    return Promise.reject(new AppError(SUPPLY_CREDENTIAL_HOLDER_INVALID));
  }
  return createCredential(
    runtime,
    tx,
    input,
    'RecordInsurance',
    (body, holder) => {
      const common = readCommon(body);
      const policyNumber = body.policy_number;
      if (
        typeof policyNumber !== 'string' ||
        policyNumber.length < 1 ||
        policyNumber.length > 128 ||
        // eslint-disable-next-line no-control-regex
        /[\u0000-\u001f\u007f-\u009f]/.test(policyNumber)
      ) {
        throw requestInvalid(['policy_number']);
      }
      assertCodeIsNotNumber(common.credentialCode, policyNumber);
      if (!isText(body.carrier_name, 200)) throw requestInvalid(['carrier_name']);
      return {
        contractorId: holder.contractorId,
        technicianId: null,
        credentialCode: common.credentialCode,
        submittedAt: runtime.clock(),
        issuedAt: common.issuedAt,
        expiresAt: common.expiresAt,
        kind: 'INSURANCE',
        insurance: {
          carrierName: body.carrier_name,
          policyNumber,
          effectiveAt: requiredInstant(body.effective_at, 'effective_at'),
        },
      };
    },
    ['credential_code', 'issued_at', 'expires_at', 'carrier_name', 'policy_number', 'effective_at'],
    'credential.insurance-record',
    true,
  );
}

// the credential machine ----------------------------------------------------------------------------

export interface CredentialInput {
  readonly actor: UserActor;
  readonly operationId: string;
  readonly credentialId: string;
  readonly body: unknown;
}

export interface CredentialDecisionInput extends CredentialInput {
  /** Who proposed and who approved it, when it is an approved manual action; the actor is checked anyway. */
  readonly alsoDecidedBy?: readonly string[];
}

async function runCredentialCommand(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: CredentialInput,
  spec: {
    readonly name: string;
    readonly operation: CredentialOperation;
    readonly action: string;
    readonly allowed: readonly string[];
    readonly command: (
      body: Readonly<Record<string, unknown>>,
      actor: UserActor,
      replay: boolean,
    ) => Promise<CredentialCommand>;
    /** The event of the move (decision D-1), built from the saved credential; none for a step with no event. */
    readonly event?: (context: EventContext, saved: Credential) => OutboxEventInput;
  },
): Promise<CommandResult<CredentialDto>> {
  const actor = assertUserActor(input.actor, spec.name);
  return observed(runtime, spec.name, input.credentialId, async () => {
    const body = readBody(input.body, spec.allowed);
    const expectedVersion = expectedVersionOf(body);
    const prior = await runtime.operations.commandOf(
      tx,
      { type: 'Credential', id: input.credentialId },
      input.operationId,
    );
    if (prior === undefined) {
      const aggregate = await runtime.credentials.loadCredential(tx, input.credentialId);
      if (aggregate === undefined) throw new AppError(SUPPLY_CREDENTIAL_NOT_FOUND);
      if (aggregate.credential.version !== expectedVersion) {
        throw staleVersion(aggregate.credential.version);
      }
      if (credentialTarget(aggregate.credential.status, spec.operation) === undefined) {
        throw new AppError(SUPPLY_INVALID_STATE_TRANSITION, {
          details: { from: aggregate.credential.status, operation: spec.operation },
        });
      }
    }
    const command = await spec.command(body, actor, prior !== undefined);
    const done = await runtime.transitions.runCredential(tx, {
      credentialId: input.credentialId,
      operationId: input.operationId,
      expectedVersion,
      command,
    });
    if (!done.replayed && done.transition !== undefined) {
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: spec.action,
        resource: { type: 'credential', id: input.credentialId },
        ...(done.transition.reasonCode === null ? {} : { reason: done.transition.reasonCode }),
        after: {
          operation: done.transition.operation,
          from: done.transition.from,
          to: done.transition.to,
          version: done.credential.version,
        },
      });
      if (spec.event !== undefined) {
        await publishEvents(runtime, tx, [
          spec.event(eventContext(actor, done.credential.statusChangedAt), done.credential),
        ]);
      }
    }
    return {
      outcome: done.replayed ? 'unchanged' : 'changed',
      aggregateId: input.credentialId,
      data: toCredentialDto(done.credential),
    };
  });
}

/** `StartCredentialVerification` (SUBMITTED to VERIFYING), staff. */
export const startCredentialVerification = (
  runtime: SupplyRuntime,
  tx: Transaction,
  input: CredentialInput,
) =>
  runCredentialCommand(runtime, tx, input, {
    name: 'StartCredentialVerification',
    operation: 'startVerification',
    action: 'credential.start-verification',
    allowed: ['expected_version'],
    command: async (_body, actor, replay) => ({
      operation: 'startVerification',
      decider: replay
        ? { userId: actor.userId, contractorIds: null }
        : await deciderFor(runtime, actor),
    }),
  });

/** `VerifyCredential`: invariant 4, a future expiry and a confirmed upload (G-3, G-5). */
export const verifyCredential = (
  runtime: SupplyRuntime,
  tx: Transaction,
  input: CredentialDecisionInput,
) =>
  runCredentialCommand(runtime, tx, input, {
    name: 'VerifyCredential',
    operation: 'verifyCredential',
    action: 'credential.verify',
    event: credentialVerifiedEvent,
    allowed: ['expected_version'],
    command: async (_body, actor, replay) => ({
      operation: 'verifyCredential',
      decider: replay
        ? { userId: actor.userId, contractorIds: null }
        : await deciderFor(runtime, actor, input.alsoDecidedBy),
    }),
  });

/** `RejectCredential`: invariant 4 and a reason code. */
export const rejectCredential = (
  runtime: SupplyRuntime,
  tx: Transaction,
  input: CredentialDecisionInput,
) =>
  runCredentialCommand(runtime, tx, input, {
    name: 'RejectCredential',
    operation: 'rejectCredential',
    action: 'credential.reject',
    event: credentialRejectedEvent,
    allowed: ['expected_version', 'reason_code'],
    command: async (body, actor, replay) => ({
      operation: 'rejectCredential',
      decider: replay
        ? { userId: actor.userId, contractorIds: null }
        : await deciderFor(runtime, actor, input.alsoDecidedBy),
      reasonCode: replay ? 'REPLAY' : readReasonCode(body, CREDENTIAL_REJECTION_REASONS),
    }),
  });

// evidence -------------------------------------------------------------------------------------------

/** The links this domain hands out are short and the store may shorten them further. */
export const EVIDENCE_UPLOAD_LINK_SECONDS = 900;

/** An implementation safety bound (not policy): open upload slots per credential. */
export const MAX_OPEN_EVIDENCE_SLOTS = 5;

function withLifetime<T>(sign: (expiresInSeconds: number | undefined) => T, seconds: number): T {
  try {
    return sign(seconds);
  } catch (error) {
    if (error instanceof TypeError) return sign(undefined);
    throw error;
  }
}

async function loadCredentialOrNotFound(
  runtime: SupplyRuntime,
  tx: Transaction,
  credentialId: string,
): Promise<CredentialAggregate> {
  const aggregate = await runtime.credentials.loadCredential(tx, credentialId);
  if (aggregate === undefined) throw new AppError(SUPPLY_CREDENTIAL_NOT_FOUND);
  return aggregate;
}

/**
 * `RequestCredentialEvidenceUpload`: a private object slot and a short signed link. The bucket is the
 * store's (configuration), the key is built here and carries no file name, and the limits are the
 * founder's (OD-SUP-002-01): unset, nothing is issued. The operation id is the evidence row's id, so
 * a domain-level retry (same operation id) finds the same slot and signs a new link for it; an HTTP replay returns the stored answer, whose link may by then have expired.
 */
export async function requestCredentialEvidenceUpload(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: CredentialInput,
): Promise<CommandResult<EvidenceUploadResponse>> {
  const name = 'RequestCredentialEvidenceUpload';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, input.credentialId, async () => {
    const body = readBody(input.body, ['content_type', 'size_bytes', 'checksum']);
    if (!isContentType(body.content_type) || !isSizeBytes(body.size_bytes)) {
      throw requestInvalid(['content_type', 'size_bytes']);
    }
    if (
      body.checksum !== undefined &&
      (typeof body.checksum !== 'string' || body.checksum.length < 1 || body.checksum.length > 256)
    ) {
      throw requestInvalid(['checksum']);
    }
    const store = runtime.store;
    if (store === undefined) throw new AppError(SUPPLY_STORAGE_UNAVAILABLE);
    const limits = runtime.evidenceLimits;
    if (limits === null) throw new AppError(SUPPLY_EVIDENCE_LIMITS_NOT_SET);
    if (
      !limits.allowedContentTypes.includes(body.content_type) ||
      body.size_bytes > limits.maxSizeBytes
    ) {
      throw new AppError(SUPPLY_EVIDENCE_LIMIT_EXCEEDED);
    }
    const aggregate = await loadCredentialOrNotFound(runtime, tx, input.credentialId);
    const { credential } = aggregate;
    if (credential.status !== 'SUBMITTED' && credential.status !== 'VERIFYING') {
      throw new AppError(SUPPLY_INVALID_STATE_TRANSITION, {
        details: { from: credential.status, operation: 'requestEvidenceUpload' },
      });
    }
    const evidenceId = readId(input.operationId, 'operation_id');
    let evidence = aggregate.evidence.find((item) => item.id === evidenceId);
    if (evidence === undefined) {
      // a bound on open slots: a link that is never used leaves an object slot (m-3)
      const open = aggregate.evidence.filter(
        (item) => item.processingStatus === 'PENDING_UPLOAD' && item.deletionStatus === 'ACTIVE',
      ).length;
      if (open >= MAX_OPEN_EVIDENCE_SLOTS) throw new AppError(SUPPLY_EVIDENCE_SLOTS_FULL);
      evidence = await runtime.credentials.addEvidence(tx, {
        id: evidenceId,
        credentialId: credential.id,
        bucket: store.bucket,
        contentType: body.content_type,
        sizeBytes: body.size_bytes,
        checksum: typeof body.checksum === 'string' ? body.checksum : null,
        uploadedBy: actor.userId,
      });
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: 'credential.evidence-request',
        resource: { type: 'credential', id: credential.id },
        after: { evidence_id: evidence.id, status: evidence.processingStatus },
      });
    } else if (
      evidence.processingStatus !== 'PENDING_UPLOAD' ||
      evidence.contentType !== body.content_type ||
      evidence.sizeBytes !== body.size_bytes
    ) {
      throw new AppError(SUPPLY_IDEMPOTENCY_MISMATCH);
    }
    const key = evidence.objectKey;
    // belt and braces: the key is the one the holder's shape demands (evidence-key.ts)
    if (
      key !==
      evidenceObjectKey(
        {
          contractorId: credential.contractorId,
          technicianId: credential.technicianId,
          kind: credential.kind,
        },
        evidence.id,
      )
    ) {
      throw new Error('the evidence object key does not match the credential holder');
    }
    const contentType = body.content_type;
    const contentLength = body.size_bytes;
    const signed = withLifetime(
      (expiresInSeconds) =>
        store.signUpload({
          key,
          contentType,
          contentLength,
          ...(expiresInSeconds === undefined ? {} : { expiresInSeconds }),
        }),
      EVIDENCE_UPLOAD_LINK_SECONDS,
    );
    return {
      outcome: 'created',
      aggregateId: credential.id,
      data: Object.freeze({
        evidence_id: evidence.id,
        credential_id: credential.id,
        upload_url: signed.url.reveal(),
        method: signed.method,
        expires_at: signed.expiresAt.toISOString(),
        required_headers: { ...signed.headers },
      }),
    };
  });
}

export interface ConfirmEvidenceInput extends CredentialInput {
  readonly evidenceId: string;
  /**
   * The store is asked while the request's transaction is open, so the question ends with the
   * caller's cancellation (the route passes the request's deadline signal): a store that never
   * answers must not keep the transaction and its connection. Never cancelled when absent (a test).
   */
  readonly cancellation?: { readonly aborted: boolean };
}

/**
 * `ConfirmCredentialEvidenceUpload`: `verified_at` comes from a real check of the stored object
 * (Constitution section 23). Missing or different objects refuse and change nothing; a provider
 * that cannot answer is the store's own failure and is never read as verified.
 */
export async function confirmCredentialEvidenceUpload(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: ConfirmEvidenceInput,
): Promise<CommandResult<EvidenceStatusResponse>> {
  const name = 'ConfirmCredentialEvidenceUpload';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, input.credentialId, async () => {
    readBody(input.body, []);
    const evidenceId = readId(input.evidenceId, 'evidence_id');
    const store = runtime.store;
    if (store === undefined) throw new AppError(SUPPLY_STORAGE_UNAVAILABLE);
    const aggregate = await loadCredentialOrNotFound(runtime, tx, input.credentialId);
    const evidence = aggregate.evidence.find((item) => item.id === evidenceId);
    if (evidence?.ownerEntityId !== aggregate.credential.id) {
      throw new AppError(SUPPLY_EVIDENCE_NOT_FOUND);
    }
    const status = (item: { id: string; processingStatus: string; verifiedAt: Date | null }) => ({
      evidence_id: item.id,
      credential_id: aggregate.credential.id,
      processing_status: item.processingStatus,
      verified: item.verifiedAt !== null,
    });
    if (evidence.verifiedAt !== null) {
      return { outcome: 'unchanged', aggregateId: aggregate.credential.id, data: status(evidence) };
    }
    // evidence of a decided credential is not added to (mirrors the request command, m-4)
    if (
      aggregate.credential.status !== 'SUBMITTED' &&
      aggregate.credential.status !== 'VERIFYING'
    ) {
      throw new AppError(SUPPLY_INVALID_STATE_TRANSITION, {
        details: { from: aggregate.credential.status, operation: 'confirmEvidenceUpload' },
      });
    }
    if (evidence.processingStatus !== 'PENDING_UPLOAD' || evidence.deletionStatus !== 'ACTIVE') {
      throw new AppError(SUPPLY_EVIDENCE_NOT_PENDING);
    }
    const verification = await verifyUpload(
      store,
      { key: evidence.objectKey, contentType: evidence.contentType, sizeBytes: evidence.sizeBytes },
      { correlationId: input.operationId, cancellation: input.cancellation ?? { aborted: false } },
    );
    if (verification.outcome === 'missing') throw new AppError(SUPPLY_EVIDENCE_NOT_UPLOADED);
    if (verification.outcome === 'mismatch') {
      throw new AppError(SUPPLY_EVIDENCE_MISMATCH, {
        details: { fields: [...verification.fields] },
      });
    }
    const now = runtime.clock();
    const confirmed = await runtime.credentials.confirmEvidenceUpload(tx, {
      id: evidence.id,
      uploadedAt: now,
      verifiedAt: now,
    });
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'credential.evidence-confirm',
      resource: { type: 'credential', id: aggregate.credential.id },
      after: { evidence_id: confirmed.id, status: confirmed.processingStatus },
    });
    return { outcome: 'changed', aggregateId: aggregate.credential.id, data: status(confirmed) };
  });
}
