import {
  type AuthIdentity,
  type Authorizer,
  requireStaffGrantStrength,
} from '@fixora/platform-auth';
import { systemActorId } from '@fixora/platform-events';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import {
  createCustomerIdentityAuthorizer,
  createCustomerIdentityFacade,
} from '@fixora/domain-customer-identity';
import {
  type CustomerIdentityApplication,
  type CustomerIdentityApplicationOptions,
  type PrivacyExportRuntime,
  createCustomerIdentityApplication,
} from '@fixora/domain-customer-identity/application';

import type { ActorResolver, ResolvedActor } from '../http/actor.js';
import type { AccountVerifier } from '../http/pipeline.js';

export interface CustomerIdentityCompositionDependencies {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** FIX-ID-004 D7: the process's one outbox (FIX-HOME-004 H-2), built by the bootstrap. */
  readonly outbox: Outbox;
  /**
   * FIX-ID-007 (OD-W3-08): the organization invitation lifetime from configuration, absent while
   * the founder has not set it. There is no default: absent, creating an invitation fails closed.
   */
  readonly organizationInvitationLifetimeMs?: number;
  /**
   * FIX-ID-006 Part C: the privacy export's storage and settings, present only when the deployment
   * sets the storage and the `PRIVACY_EXPORT_*` keys. Absent, `RequestDataExport` answers 503.
   */
  readonly privacyExport?: PrivacyExportRuntime;
}

export interface CustomerIdentityComposition {
  /** The commands, queries and resource lookups the identity routes call (D5). */
  readonly application: CustomerIdentityApplication;
  /** The pipeline's actor step (D4), over the facade's `resolveActor`. */
  readonly actorResolver: ActorResolver;
  /**
   * The property ids a user may access, over the facade's `getPropertyAccess` (ADR-0011 R1): what
   * the composed Home Intelligence property list asks Customer & Identity (FIX-HOME-002 D11).
   */
  readonly propertyAccess: (userId: string) => Promise<readonly string[]>;
  /**
   * The Customer & Identity `Authorizer` (FIX-ID-005 D2, D15): the platform authorisation port's
   * implementation over current `identity` rows, which the bootstrap passes to the server in place
   * of `DENY_ALL_AUTHORIZER`.
   */
  readonly authorizer: Authorizer;
  /**
   * ADR-0014 decision 4: the pipeline's email-verification step. Runs `VerifyUser` as the registered
   * system actor `identity.email-verification` for a `PENDING_VERIFICATION` account (the pipeline
   * calls it only when the provider reported the email verified); idempotent.
   */
  readonly accountVerifier: AccountVerifier;
}

/** The registry key of the actor that verifies an account on the provider's report (ADR-0014). */
export const EMAIL_VERIFICATION_ACTOR_KEY = 'identity.email-verification';

/**
 * The options the production composition passes to `createCustomerIdentityApplication`: the
 * database, the logger, the telemetry and the process's outbox (FIX-ID-004 D7), and nothing else. In particular never `systemActors`,
 * the test-only registry override (FIX-ID-002 D10): in production each system-actor operation
 * keeps its own key list over the registry of `contracts/schemas/system-actors.json`.
 */
export function customerIdentityApplicationOptions(
  deps: CustomerIdentityCompositionDependencies,
): CustomerIdentityApplicationOptions {
  return Object.freeze({
    database: deps.database,
    logger: deps.logger,
    telemetry: deps.telemetry,
    outbox: deps.outbox,
    ...(deps.organizationInvitationLifetimeMs === undefined
      ? {}
      : { organizationInvitationLifetimeMs: deps.organizationInvitationLifetimeMs }),
    ...(deps.privacyExport === undefined ? {} : { privacyExport: deps.privacyExport }),
  });
}

/**
 * The Customer & Identity composition of `fixora-api` (FIX-ID-002 decisions D4, D5 and D10): the
 * application over the request transaction and the `ActorResolver` over the cross-domain facade,
 * which reads on its own connection before any request transaction opens (ADR-0011 T2). A failed
 * lookup rejects with its own code (`DATABASE_UNAVAILABLE`, retryable) and is never read as
 * unregistered or anonymous. One module per domain, so the bootstrap never imports two domains'
 * application entries in one place (`ARCH_ROUTE_SINGLE_APPLICATION`).
 */
export function composeCustomerIdentity(
  deps: CustomerIdentityCompositionDependencies,
): CustomerIdentityComposition {
  if (!isRecord(deps)) throw new TypeError('composeCustomerIdentity: deps must be an object');
  const facade = createCustomerIdentityFacade({ database: deps.database });
  const application = createCustomerIdentityApplication(customerIdentityApplicationOptions(deps));
  const actorResolver: ActorResolver = Object.freeze({
    async resolve(identity: AuthIdentity): Promise<ResolvedActor> {
      const actor = await facade.resolveActor(identity.provider, identity.subject);
      return actor.kind === 'user'
        ? Object.freeze({ kind: 'user', id: actor.id, status: actor.status })
        : Object.freeze({ kind: 'unregistered' });
    },
  });
  const propertyAccess = async (userId: string): Promise<readonly string[]> =>
    (await facade.getPropertyAccess(userId)).propertyIds;
  const authorizer = createCustomerIdentityAuthorizer({
    database: deps.database,
    telemetry: deps.telemetry,
    // counted before the pipeline's own floor (enforceStaffGrantStrength) refuses it, so a strength
    // refusal is recorded as such and never as an allow
    staffStrength: (principal, decision) => {
      requireStaffGrantStrength(principal, decision, new Date());
    },
  });
  const verificationActor = Object.freeze({
    type: 'system' as const,
    id: systemActorId(EMAIL_VERIFICATION_ACTOR_KEY),
  });
  const accountVerifier: AccountVerifier = Object.freeze({
    async verify({
      identity,
      actor,
    }: Parameters<AccountVerifier['verify']>[0]): Promise<ResolvedActor> {
      if (actor.kind !== 'user' || actor.status !== 'PENDING_VERIFICATION') return actor;
      const context = await application.queries.getCurrentUserContext(identity);
      // read at the moment of the change: an account another request already verified is left alone
      if (!context.registered || context.version === undefined) return actor;
      // an account another request already verified (or changed) is reported as it now stands
      if (context.account_status !== 'PENDING_VERIFICATION') {
        return context.account_status === undefined
          ? actor
          : Object.freeze({ kind: 'user', id: actor.id, status: context.account_status });
      }
      const expectedVersion = context.version;
      await deps.database.transaction((tx) =>
        application.commands.verifyUser(tx, {
          actor: verificationActor,
          userId: actor.id,
          expectedVersion,
        }),
      );
      return Object.freeze({ kind: 'user', id: actor.id, status: 'ACTIVE' });
    },
  });
  return Object.freeze({
    application,
    actorResolver,
    propertyAccess,
    authorizer,
    accountVerifier,
  });
}
