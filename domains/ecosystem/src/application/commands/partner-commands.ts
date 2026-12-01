import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND,
  ECOSYSTEM_PARTNER_NOT_FOUND,
  ECOSYSTEM_WRITE_CONFLICT,
} from '../../domain/errors/ecosystem-errors.js';
import { assertExternalProvenance } from '../../domain/state-machines/invariant-rules.js';
import {
  isCode,
  isDisplayName,
  isExternalToken,
  isLabel,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { isEntitlementKey, isExternalSubjectType } from '../../domain/value-objects/vocabulary.js';
import {
  type EntitlementDto,
  type ExternalIdentifierDto,
  type PartnerDto,
  toEntitlementDto,
  toExternalIdentifierDto,
  toPartnerDto,
} from '../queries/dto.js';
import {
  type CommandResult,
  type EcosystemRuntime,
  auditChange,
  claimOperation,
  creationRecord,
  frozen,
  handOver,
  observed,
  readId,
  requestInvalid,
  requireExpectedVersion,
  userActor,
} from './runtime.js';

/**
 * The partner-side staff commands of FIX-ECO-002 (plan section 3): `CreatePartner`,
 * `GrantPartnerEntitlement`, `RevokePartnerEntitlement` (OD-W10-12 A) and `MapExternalIdentifier`.
 * Each runs in the caller's transaction, audits once and never writes a partner's free text into an
 * audit row.
 */

/** The most organizations one `CreatePartner` may carry: an engineering request bound, not a rule. */
export const MAX_ORGANIZATIONS_PER_CREATE = 20;

// CreatePartner -----------------------------------------------------------------------------------

export interface CreatePartnerInput {
  readonly actor: unknown;
  /** The partner's id: a fresh one per handler run (plan D-7). */
  readonly operationId: unknown;
  readonly partnerKey: unknown;
  readonly displayName: unknown;
  /** Display names of the partner's organizations (ADR-0012 R8 scope ids later); optional. */
  readonly organizations?: unknown;
}

export function createPartnerCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: CreatePartnerInput,
): Promise<CommandResult<PartnerDto>> {
  const name = 'CreatePartner';
  const actor = userActor(input.actor, name);
  const id = readId(input.operationId, 'operation_id');
  return observed(runtime, name, { type: 'Partner', id }, async () => {
    const invalid: string[] = [];
    if (!isLabel(input.partnerKey)) invalid.push('partner_key');
    if (!isDisplayName(input.displayName)) invalid.push('display_name');
    const organizations = input.organizations ?? [];
    if (
      !Array.isArray(organizations) ||
      organizations.length > MAX_ORGANIZATIONS_PER_CREATE ||
      !organizations.every(isDisplayName)
    ) {
      invalid.push('organizations');
    }
    if (invalid.length > 0) throw requestInvalid(invalid);
    if (!(await claimOperation(runtime, tx, { type: 'Partner', id }, id, name))) {
      const earlier = await runtime.partners.loadPartner(tx, id);
      if (earlier === undefined) throw new AppError(ECOSYSTEM_PARTNER_NOT_FOUND);
      const orgs = await runtime.partners.listOrganizations(tx, id);
      return frozen('unchanged', id, toPartnerDto(earlier, orgs));
    }
    const partner = await runtime.partners.createPartner(tx, {
      id,
      partnerKey: input.partnerKey as string,
      displayName: input.displayName as string,
    });
    const orgs = [];
    for (const displayName of organizations as string[]) {
      orgs.push(await runtime.partners.addOrganization(tx, id, { displayName }));
    }
    await handOver(runtime, tx, name, [creationRecord('Partner', 'createPartner', id)], actor);
    await auditChange(runtime, tx, {
      actor,
      action: 'ecosystem.partner.created',
      resource: { type: 'partner', id },
      before: null,
      after: { partner_key: partner.partnerKey, organizations: orgs.length },
    });
    return frozen('created', id, toPartnerDto(partner, orgs));
  });
}

// GrantPartnerEntitlement -------------------------------------------------------------------------

export interface GrantEntitlementInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly partnerId: unknown;
  readonly entitlementKey: unknown;
  /** An opaque upper-case code; no list is seeded (FIX-ECO-001 D-10). */
  readonly reasonCode: unknown;
}

/**
 * Grants one closed entitlement key to a partner (OD-W10-12 A; invariant 6), recording the granting
 * staff member and the reason code. At most one current entitlement per key: a second grant is
 * `ECOSYSTEM_WRITE_CONFLICT`. Deny by default: nothing is granted otherwise.
 */
export function grantPartnerEntitlementCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: GrantEntitlementInput,
): Promise<CommandResult<EntitlementDto>> {
  const name = 'GrantPartnerEntitlement';
  const actor = userActor(input.actor, name);
  const id = readId(input.operationId, 'operation_id');
  return observed(runtime, name, { type: 'PartnerEntitlement', id }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.partnerId)) invalid.push('partner_id');
    if (!isEntitlementKey(input.entitlementKey)) invalid.push('entitlement_key');
    if (!isCode(input.reasonCode)) invalid.push('reason_code');
    if (invalid.length > 0 || !isEntitlementKey(input.entitlementKey)) {
      throw requestInvalid(invalid);
    }
    const partnerId = input.partnerId as string;
    if ((await runtime.partners.loadPartner(tx, partnerId)) === undefined) {
      throw new AppError(ECOSYSTEM_PARTNER_NOT_FOUND);
    }
    if (!(await claimOperation(runtime, tx, { type: 'PartnerEntitlement', id }, id, name))) {
      const earlier = await runtime.entitlements.loadEntitlement(tx, id);
      if (earlier === undefined) throw new AppError(ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND);
      return frozen('unchanged', id, toEntitlementDto(earlier));
    }
    if (
      (await runtime.entitlements.findCurrentEntitlement(tx, partnerId, input.entitlementKey)) !==
      undefined
    ) {
      throw new AppError(ECOSYSTEM_WRITE_CONFLICT);
    }
    const entitlement = await runtime.entitlements.grantEntitlement(tx, {
      id,
      partnerId,
      entitlementKey: input.entitlementKey,
      grantedByUserId: actor.userId,
      grantReasonCode: input.reasonCode as string,
      grantedAt: runtime.clock(),
    });
    await auditChange(runtime, tx, {
      actor,
      action: 'ecosystem.entitlement.granted',
      resource: { type: 'partner_entitlement', id },
      before: null,
      after: {
        partner_id: partnerId,
        entitlement_key: entitlement.entitlementKey,
        reason_code: entitlement.grantReasonCode,
        version: entitlement.version,
      },
    });
    return frozen('created', id, toEntitlementDto(entitlement));
  });
}

// RevokePartnerEntitlement ------------------------------------------------------------------------

export interface RevokeEntitlementInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly partnerId: unknown;
  readonly entitlementId: unknown;
  readonly reasonCode: unknown;
  readonly expectedVersion: unknown;
}

/** Revokes an entitlement under its version (OD-W10-12 A: a revocation stops the next delivery). */
export function revokePartnerEntitlementCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: RevokeEntitlementInput,
): Promise<CommandResult<EntitlementDto>> {
  const name = 'RevokePartnerEntitlement';
  const actor = userActor(input.actor, name);
  const id = readId(input.entitlementId, 'entitlement_id');
  return observed(runtime, name, { type: 'PartnerEntitlement', id }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.partnerId)) invalid.push('partner_id');
    if (!isCode(input.reasonCode)) invalid.push('reason_code');
    if (invalid.length > 0) throw requestInvalid(invalid);
    const entitlement = await runtime.entitlements.loadEntitlement(tx, id);
    // another partner's entitlement answers exactly as an unknown one
    if (entitlement === undefined || entitlement.partnerId !== input.partnerId) {
      throw new AppError(ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND);
    }
    const aggregate = { type: 'PartnerEntitlement' as const, id };
    if (!(await claimOperation(runtime, tx, aggregate, input.operationId, name))) {
      return frozen('unchanged', id, toEntitlementDto(entitlement));
    }
    requireExpectedVersion(entitlement.version, input.expectedVersion);
    if (entitlement.revokedAt !== null) throw new AppError(ECOSYSTEM_WRITE_CONFLICT);
    const revoked = await runtime.entitlements.revokeEntitlement(tx, {
      id,
      version: entitlement.version,
      revokedByUserId: actor.userId,
      revokeReasonCode: input.reasonCode as string,
      revokedAt: runtime.clock(),
    });
    await auditChange(runtime, tx, {
      actor,
      action: 'ecosystem.entitlement.revoked',
      resource: { type: 'partner_entitlement', id },
      before: { current: true, version: entitlement.version },
      after: {
        current: false,
        entitlement_key: revoked.entitlementKey,
        reason_code: input.reasonCode as string,
        version: revoked.version,
      },
    });
    return frozen('changed', id, toEntitlementDto(revoked));
  });
}

// MapExternalIdentifier ---------------------------------------------------------------------------

export interface MapExternalIdentifierInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly partnerId: unknown;
  readonly externalSource: unknown;
  readonly externalId: unknown;
  readonly sourceVersion: unknown;
  readonly subjectType: unknown;
  readonly partnerOrganizationId?: unknown;
}

/**
 * Maps a partner system's id to the partner itself or one of its organizations (OD-W10-04 A: never a
 * person, a home or a job). The provenance is complete (invariant 2); the sync time is Fixora's
 * clock. A mapping already held for the same source and id is re-synced (moved only when strictly
 * later) if it names the same subject; another subject is `ECOSYSTEM_WRITE_CONFLICT`.
 */
export function mapExternalIdentifierCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: MapExternalIdentifierInput,
): Promise<CommandResult<ExternalIdentifierDto>> {
  const name = 'MapExternalIdentifier';
  const actor = userActor(input.actor, name);
  const operationId = readId(input.operationId, 'operation_id');
  return observed(runtime, name, { type: 'ExternalIdentifier', id: undefined }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.partnerId)) invalid.push('partner_id');
    if (!isLabel(input.externalSource)) invalid.push('external_source');
    if (!isExternalToken(input.externalId)) invalid.push('external_id');
    if (!isExternalToken(input.sourceVersion)) invalid.push('source_version');
    if (!isExternalSubjectType(input.subjectType)) invalid.push('subject_type');
    const organizationId = input.partnerOrganizationId ?? null;
    if (
      (input.subjectType === 'PARTNER_ORGANIZATION' && !isUuid(organizationId)) ||
      (input.subjectType === 'PARTNER' && organizationId !== null)
    ) {
      invalid.push('partner_organization_id');
    }
    if (invalid.length > 0 || !isExternalSubjectType(input.subjectType)) {
      throw requestInvalid(invalid);
    }
    const partnerId = input.partnerId as string;
    const syncedAt = runtime.clock();
    const provenance = {
      externalSource: input.externalSource,
      externalId: input.externalId,
      sourceVersion: input.sourceVersion,
      lastSyncedAt: syncedAt,
    };
    assertExternalProvenance(provenance);
    if ((await runtime.partners.loadPartner(tx, partnerId)) === undefined) {
      throw new AppError(ECOSYSTEM_PARTNER_NOT_FOUND);
    }
    const existing = await runtime.identifiers.resolveExternalIdentifier(
      tx,
      partnerId,
      input.externalSource as string,
      input.externalId as string,
    );
    const aggregateId = existing?.id ?? operationId;
    const aggregate = { type: 'ExternalIdentifier' as const, id: aggregateId };
    if (!(await claimOperation(runtime, tx, aggregate, operationId, name))) {
      if (existing === undefined) throw new AppError(ECOSYSTEM_WRITE_CONFLICT);
      return frozen('unchanged', existing.id, toExternalIdentifierDto(existing));
    }
    if (existing !== undefined) {
      if (
        existing.subjectType !== input.subjectType ||
        existing.partnerOrganizationId !== organizationId
      ) {
        throw new AppError(ECOSYSTEM_WRITE_CONFLICT);
      }
      if (existing.sourceVersion === input.sourceVersion) {
        return frozen('unchanged', existing.id, toExternalIdentifierDto(existing));
      }
      const synced = await runtime.identifiers.recordIdentifierSync(tx, {
        id: existing.id,
        sourceVersion: input.sourceVersion as string,
        lastSyncedAt: syncedAt,
      });
      if (synced === undefined) throw new AppError(ECOSYSTEM_WRITE_CONFLICT);
      if (synced.applied) {
        await auditChange(runtime, tx, {
          actor,
          action: 'ecosystem.external-identifier.synced',
          resource: { type: 'external_identifier', id: existing.id },
          // the Fixora clock values of the two syncs; the partner's tokens stay out (FIX-ECO-001 D-19)
          before: { last_synced_at: existing.lastSyncedAt.toISOString() },
          after: {
            partner_id: partnerId,
            subject_type: existing.subjectType,
            last_synced_at: synced.value.lastSyncedAt.toISOString(),
          },
        });
      }
      return frozen(
        synced.applied ? 'changed' : 'unchanged',
        existing.id,
        toExternalIdentifierDto(synced.value),
      );
    }
    const mapped = await runtime.identifiers.mapExternalIdentifier(tx, {
      id: operationId,
      partnerId,
      externalSource: input.externalSource as string,
      externalId: input.externalId as string,
      sourceVersion: input.sourceVersion as string,
      lastSyncedAt: syncedAt,
      subjectType: input.subjectType,
      partnerOrganizationId: organizationId as string | null,
    });
    await handOver(
      runtime,
      tx,
      name,
      [creationRecord('ExternalIdentifier', 'mapExternalIdentifier', mapped.id)],
      actor,
    );
    // the external id and source are the partner's tokens: never in an audit row (FIX-ECO-001 D-19)
    await auditChange(runtime, tx, {
      actor,
      action: 'ecosystem.external-identifier.mapped',
      resource: { type: 'external_identifier', id: mapped.id },
      before: null,
      after: { partner_id: partnerId, subject_type: mapped.subjectType },
    });
    return frozen('created', mapped.id, toExternalIdentifierDto(mapped));
  });
}
