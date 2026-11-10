import type { Transaction } from '@fixora/platform-database';
import { AUTH_FORBIDDEN } from '@fixora/platform-auth';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import type { Grantee } from '../../domain/aggregates/property-access.js';
import {
  IDENTITY_HOUSEHOLD_NOT_FOUND,
  IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND,
} from '../../domain/errors/identity-errors.js';
import type { IdentityActor } from '../../domain/state-machines/account.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import { householdRepository } from '../../infrastructure/repositories/household-repository.js';
import {
  type CommandResult,
  type CommandRuntime,
  type SystemActor,
  type UserActor,
  assertSystemActor,
  assertUserActor,
  audit,
  observe,
  readBody,
  readPathId,
  requestInvalid,
} from './command-support.js';
import { declareIdentityPermission } from './permission.js';
import { appendCommandEvents } from './identity-events.js';

/**
 * `GrantPropertyAccess` and `RevokePropertyAccess` (FIX-ID-002 decisions D2 and D10;
 * OD-ID-005-01; reading R-2). A grant is made by a privileged user (the management route) or by a
 * registered system actor the operation names (the FIX-ID-004 consumer, no route); the grantee is
 * explicit (invariant 2) and, in Wave 1, a household only: a grant to a user directly is the
 * tenant and guest mechanism of a later wave with its own permission set (ADR-0012 R14), and
 * `property-access.revoke` is bound to `household` (R17), so such a grant could never be revoked
 * (review finding). Both paths refuse it with `IDENTITY_REQUEST_INVALID` naming `grantee_type`;
 * the body keeps the field so that wave can widen it additively. There is no property existence check: Home
 * Intelligence depends on Identity, so no port exists (ADR-0011 S4), and a grant to an unknown
 * property id grants nothing the Home facade would serve. A revocation is by the grant id and takes
 * effect on the next request (no cache, ADR-0011 R2); its route authorises against the household
 * that holds the grant (`property-access.revoke` is bound to `household`, reading R-2).
 */

export const PROPERTY_ACCESS_GRANT = declareIdentityPermission({
  key: 'property-access.grant',
  resourceType: 'property',
  description: 'Grant a household access to a property (GrantPropertyAccess; privileged).',
});

export const PROPERTY_ACCESS_REVOKE = declareIdentityPermission({
  key: 'property-access.revoke',
  resourceType: 'household',
  description:
    'Revoke a property access grant held by a household (RevokePropertyAccess): its owners, or a privileged user.',
});

/**
 * D10: the registry keys of the system actors that may invoke `GrantPropertyAccess`: the
 * `PROPERTY_CREATED` consumer of FIX-ID-004 (D9, D12), added with its registry entry.
 */
export const GRANT_PROPERTY_ACCESS_SYSTEM_ACTOR_KEYS: readonly string[] = Object.freeze([
  'customer-identity.property-created',
]);

export interface PropertyAccessGrantDto {
  readonly property_access_grant_id: string;
  readonly property_id: string;
  readonly grantee_type: 'household' | 'user';
  readonly grantee_id: string;
}

function granteeId(grantee: Grantee): string {
  return grantee.type === 'household' ? grantee.householdId : grantee.userId;
}

async function grant(
  runtime: CommandRuntime,
  tx: Transaction,
  actor: IdentityActor,
  auditActor: { readonly type: 'user' | 'system'; readonly id: string },
  propertyId: string,
  grantee: Grantee,
): Promise<CommandResult<PropertyAccessGrantDto>> {
  // Wave 1 grants to households only (ADR-0012 R14; see the module comment)
  if (grantee.type !== 'household') throw requestInvalid(['grantee_type']);
  // an unknown household is a 404 rather than a refused foreign key
  if ((await runtime.store.loadHousehold(tx, grantee.householdId)) === undefined) {
    throw new AppError(IDENTITY_HOUSEHOLD_NOT_FOUND);
  }
  const result = await runtime.store.runGrantPropertyAccess(tx, { actor, propertyId, grantee });
  if (result.outcome === 'refused') {
    // D9 (ADR-0011 P-a): the system path's repeat of an active grant is a no-op, never a refusal,
    // so the PROPERTY_CREATED consumer applies once even when a privileged user granted first
    if (result.alreadyInState && actor.type === 'system') {
      const active = await runtime.store.findActiveGrant(tx, propertyId, grantee);
      if (active !== undefined) {
        return {
          outcome: 'unchanged',
          aggregateId: active,
          data: Object.freeze({
            property_access_grant_id: active,
            property_id: propertyId,
            grantee_type: grantee.type,
            grantee_id: granteeId(grantee),
          }),
          event: null,
        };
      }
    }
    throw result.error;
  }
  const grantId = result.state.id;
  const data: PropertyAccessGrantDto = Object.freeze({
    property_access_grant_id: grantId,
    property_id: propertyId,
    grantee_type: grantee.type,
    grantee_id: granteeId(grantee),
  });
  await audit(runtime, tx, {
    actor: auditActor,
    action: 'identity.property_access_grant.grant',
    resource: { type: 'property_access_grant', id: grantId },
    before: { ...result.audit.before },
    after: {
      ...result.audit.after,
      property_id: propertyId,
      grantee_type: data.grantee_type,
      grantee_id: data.grantee_id,
    },
  });
  return appendCommandEvents(runtime, tx, auditActor, {
    outcome: 'created',
    aggregateId: grantId,
    data,
    event: {
      eventType: 'PROPERTY_ACCESS_GRANTED',
      aggregateType: 'property_access_grant',
      aggregateId: grantId,
      facts: { ...data },
    },
  });
}

export interface GrantPropertyAccessCommandInput {
  readonly actor: UserActor;
  /** `{ property_id, grantee_type, grantee_id }`. */
  readonly body: unknown;
}

/** The privileged grant (the management route). */
export function grantPropertyAccess(
  runtime: CommandRuntime,
  tx: Transaction,
  input: GrantPropertyAccessCommandInput,
): Promise<CommandResult<PropertyAccessGrantDto>> {
  return observe(
    runtime,
    { operation: 'GrantPropertyAccess', aggregateType: 'property_access_grant' },
    async () => {
      if (!isRecord(input)) throw new TypeError('GrantPropertyAccess: input must be an object');
      const actor = assertUserActor(input.actor, 'GrantPropertyAccess');
      const body = readBody(input.body, ['property_id', 'grantee_type', 'grantee_id']);
      const invalid: string[] = [];
      if (!isUuid(body.property_id)) invalid.push('property_id');
      if (body.grantee_type !== 'household') invalid.push('grantee_type');
      if (!isUuid(body.grantee_id)) invalid.push('grantee_id');
      if (invalid.length > 0) throw requestInvalid(invalid);
      const grantee: Grantee = { type: 'household', householdId: body.grantee_id as string };
      // FIX-SEC-004 H-S1 review M-1: the privileged grant is staff authority (the management route).
      // A staff member never grants access to a household they are themselves an active member of:
      // that would let a platform actor give itself the household's relationship, which the
      // relationship-first grant order (ADR-0012 note of 2026-11-09) would then treat as a customer
      // grant. Refused fail-closed before anything is written; staff act on others' households
      // through /manage with staff authority.
      const own = await householdRepository.listActiveHouseholdsOfUser(tx, actor.userId);
      if (own.includes(grantee.householdId)) throw new AppError(AUTH_FORBIDDEN);
      return grant(
        runtime,
        tx,
        actor,
        { type: 'user', id: actor.userId },
        body.property_id as string,
        grantee,
      );
    },
  );
}

export interface SystemGrantPropertyAccessInput {
  readonly actor: SystemActor;
  readonly propertyId: string;
  readonly grantee: Grantee;
}

/** The system grant (no route): a registered system actor `GRANT_PROPERTY_ACCESS_SYSTEM_ACTOR_KEYS` names. */
export function grantPropertyAccessAsSystem(
  runtime: CommandRuntime,
  tx: Transaction,
  input: SystemGrantPropertyAccessInput,
): Promise<CommandResult<PropertyAccessGrantDto>> {
  return observe(
    runtime,
    { operation: 'GrantPropertyAccess', aggregateType: 'property_access_grant' },
    async () => {
      if (!isRecord(input)) throw new TypeError('GrantPropertyAccess: input must be an object');
      const actor = assertSystemActor(
        runtime,
        'GrantPropertyAccess',
        GRANT_PROPERTY_ACCESS_SYSTEM_ACTOR_KEYS,
        input.actor,
      );
      if (!isUuid(input.propertyId)) {
        throw new TypeError('GrantPropertyAccess: propertyId must be a lowercase uuid');
      }
      return grant(runtime, tx, { type: 'system' }, actor, input.propertyId, input.grantee);
    },
  );
}

export interface RevokePropertyAccessCommandInput {
  readonly actor: UserActor;
  readonly grantId: string;
  readonly body?: unknown;
}

export interface RevokedPropertyAccessGrantDto {
  readonly property_access_grant_id: string;
  readonly property_id: string;
  readonly state: 'revoked';
}

export function revokePropertyAccess(
  runtime: CommandRuntime,
  tx: Transaction,
  input: RevokePropertyAccessCommandInput,
): Promise<CommandResult<RevokedPropertyAccessGrantDto>> {
  return observe(
    runtime,
    {
      operation: 'RevokePropertyAccess',
      aggregateType: 'property_access_grant',
      ...(isRecord(input) && typeof input.grantId === 'string'
        ? { aggregateId: input.grantId }
        : {}),
    },
    async () => {
      if (!isRecord(input)) throw new TypeError('RevokePropertyAccess: input must be an object');
      const actor = assertUserActor(input.actor, 'RevokePropertyAccess');
      const grantId = readPathId(input.grantId, 'property_access_grant_id');
      readBody(input.body, []);
      const existing = await runtime.store.loadGrant(tx, grantId);
      if (existing === undefined) throw new AppError(IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND);
      const result = await runtime.store.runRevokePropertyAccess(tx, { actor, grantId });
      if (result.outcome === 'refused') throw result.error;
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.property_access_grant.revoke',
        resource: { type: 'property_access_grant', id: grantId },
        before: { ...result.audit.before },
        after: {
          ...result.audit.after,
          property_id: existing.propertyId,
          grantee_type: existing.grantee.type,
          grantee_id: granteeId(existing.grantee),
        },
      });
      return appendCommandEvents(
        runtime,
        tx,
        { type: 'user', id: actor.userId },
        {
          outcome: 'changed',
          aggregateId: grantId,
          data: Object.freeze({
            property_access_grant_id: grantId,
            property_id: existing.propertyId,
            state: 'revoked' as const,
          }),
          event: {
            eventType: 'PROPERTY_ACCESS_REVOKED',
            aggregateType: 'property_access_grant',
            aggregateId: grantId,
            facts: {
              property_access_grant_id: grantId,
              property_id: existing.propertyId,
              grantee_type: existing.grantee.type,
              grantee_id: granteeId(existing.grantee),
            },
          },
        },
      );
    },
  );
}
