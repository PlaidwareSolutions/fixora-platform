/**
 * Test support of the FIX-HOME-002 API integration suites (plan section 1.5): over the real
 * pipeline and PostgreSQL of `identity-api.ts` (which composes the home routes too), an authoriser
 * that allows chosen principals chosen Home permissions on chosen resources, the fixtures a
 * property test needs, and the row counts of the `home` schema. Users are registered through the
 * API, so the pipeline's actor step resolves them from real `identity` rows. Test-only: excluded
 * from the build.
 */
import { randomUUID } from 'node:crypto';

import type {
  AllowingGrant,
  AuthorizationDecision,
  AuthorizationRequest,
  Authorizer,
} from '@fixora/platform-auth';
import type { DatabaseTestAdmin } from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';

import {
  type CallResult,
  type IdentityApi,
  type Principal,
  TEST_SYSTEM_ACTOR_ID,
  activeUser,
} from './identity-api.js';

/** Every Home Intelligence permission key (the plan's section 1.2.2). */
export const HOME_KEYS: readonly string[] = Object.freeze([
  'property.list',
  'property.create',
  'property.read',
  'property.update',
  'property.activate',
  'property.archive',
  'equipment.write',
  'fact.dispute',
]);

/** What a member holds under OD-ID-005-01 (no create, activate or archive: OD-HOME-002-01). */
export const MEMBER_KEYS: readonly string[] = Object.freeze([
  'property.list',
  'property.read',
  'property.update',
  'equipment.write',
  'fact.dispute',
]);

/** A test address; its parts are searched for in audit rows and log lines (AC-09). */
export const ADDRESS = Object.freeze({
  line1: '4821 Wandering Heron Lane',
  line2: 'Unit 17B',
  city: 'Sugarbrook',
  region_code: 'TX',
  postal_code: '77479',
  country_code: 'US',
});

/** One allowance: a principal may use these keys on any resource of these ids (or on none). */
export interface Allowance {
  readonly principal: Principal;
  readonly keys: readonly string[];
  /** Resource ids the keys apply to; a key with no resource type is allowed without one. */
  readonly resources?: readonly string[];
  /**
   * The grant the allow names (ADR-0012 note of 2026-11-09), as the real Authorizer reports it; for
   * example a staff grant for an administrator through platform scope (FIX-HOME-009 review M-1).
   */
  readonly allowedBy?: AllowingGrant;
}

/**
 * A staff grant through platform scope, as the real Authorizer names an administrator's allow
 * (ADR-0012 note of 2026-11-09), for provider A's admin (FIX-HOME-009 review M-1).
 *
 * Review n-3: the `fixture_` labels here are not roles of the ADR-0012 vocabulary. No route or
 * domain decides by a role label (R10); the record-write check reads only `roleKind`, so any label
 * satisfying the grant grammar serves, and a `fixture_` prefix makes it plain that none is meant.
 * The fixtures live in this file, not in `home-actors.ts`, because `home-policy-review.test.ts`
 * scans the matrix suites and their actor modules for any role name or `role:` field (actors must be
 * permission keys there); this file is the shared request and authoriser support those modules
 * import, outside that scan by design, as `grantHousehold` and `allowanceAuthorizer` are.
 */
export const STAFF_GRANT: AllowingGrant = Object.freeze({
  role: 'fixture_staff_role',
  roleKind: 'staff',
  scopeType: 'platform',
});

/**
 * A household grant (R17 (a)), as the real Authorizer names a household owner's or member's allow
 * (`customer`, household scope): the only kind besides `partner` a record write is allowed through
 * (review m-4). Same fixture label rule as above.
 */
export const CUSTOMER_GRANT: AllowingGrant = Object.freeze({
  role: 'fixture_household_role',
  roleKind: 'customer',
  scopeType: 'household',
});

const ALLOW: AuthorizationDecision = Object.freeze({ kind: 'allow' });
const DENY: AuthorizationDecision = Object.freeze({ kind: 'deny' });

/**
 * An authoriser in the shape FIX-ID-005's will have for these routes: a principal is allowed a key
 * on a resource it was given (household or property), or a key without a resource when the request
 * names none; everything else is denied. `resources` omitted allows the keys on any resource.
 */
export function allowanceAuthorizer(allowances: readonly Allowance[]): Authorizer {
  return Object.freeze({
    name: 'home-test-authorizer',
    decide(request: AuthorizationRequest): Promise<AuthorizationDecision> {
      const { subject } = request.principal.identity;
      const allowed = allowances.find(
        (allowance) =>
          allowance.principal.subject === subject &&
          allowance.keys.includes(request.permission.key) &&
          (request.resource === undefined ||
            allowance.resources === undefined ||
            allowance.resources.includes(request.resource.id)),
      );
      if (allowed === undefined) return Promise.resolve(DENY);
      return Promise.resolve(
        allowed.allowedBy === undefined
          ? ALLOW
          : Object.freeze({ kind: 'allow' as const, allowedBy: allowed.allowedBy }),
      );
    },
  });
}

/** Lets the principals of `allowances` act; replaces the authoriser of every earlier call. */
export function allow(api: IdentityApi, allowances: readonly Allowance[]): void {
  api.authorizer.use(allowanceAuthorizer(allowances));
}

/** A verified user with a household of its own (through the identity application). */
export async function homeowner(api: IdentityApi): Promise<{
  readonly principal: Principal;
  readonly userId: string;
  readonly householdId: string;
}> {
  const user = await activeUser(api);
  const household = await runWithContext({ correlation_id: randomUUID() }, () =>
    api.faults.transaction((tx) =>
      api.application.commands.createHousehold(tx, {
        actor: { type: 'user', userId: user.userId },
      }),
    ),
  );
  return {
    principal: user.principal,
    userId: user.userId,
    householdId: household.data.household_id,
  };
}

/**
 * Grants a household access to a property as Customer & Identity's `PROPERTY_CREATED` consumer
 * will (FIX-ID-004): through the identity application, as the test system actor.
 */
export async function grantHousehold(
  api: IdentityApi,
  propertyId: string,
  householdId: string,
): Promise<void> {
  await runWithContext({ correlation_id: randomUUID() }, () =>
    api.faults.transaction((tx) =>
      api.application.commands.grantPropertyAccessAsSystem(tx, {
        actor: { type: 'system', id: TEST_SYSTEM_ACTOR_ID },
        propertyId,
        grantee: { type: 'household', householdId },
      }),
    ),
  );
}

/** `POST /api/v1/properties` for the household, with the address unless `address: null`. */
export function createPropertyCall(
  api: IdentityApi,
  principal: Principal,
  householdId: string,
  options: { readonly address?: unknown; readonly key?: string } = {},
): Promise<CallResult> {
  return api.call({
    operationId: 'createProperty',
    method: 'POST',
    path: '/api/v1/properties',
    principal,
    ...(options.key === undefined ? {} : { key: options.key }),
    body: {
      household_id: householdId,
      ...(options.address === undefined ? { address: ADDRESS } : { address: options.address }),
    },
  });
}

/**
 * Row counts of every `home` table, the audit table, the idempotency table and (FIX-HOME-005 D8) the
 * outbox table, so a refused or failed command is shown to append no event.
 */
export interface HomeRowCounts {
  readonly home: number;
  readonly audit: number;
  readonly idempotency: number;
  readonly outbox: number;
}

export interface HomeRowCountOptions {
  /**
   * Leave out the `event-consumer:` markers of `platform.idempotency_records`. A suite that runs a
   * real `fixora-worker` has consumers writing a marker, and nothing else, whenever they get to an
   * event: a count taken while the worker is still draining the sign-up's events would see one
   * arrive between two reads. The HTTP records, which the suite's own calls write, stay counted.
   */
  readonly excludeConsumerMarkers?: boolean;
}

export async function homeRowCounts(
  admin: DatabaseTestAdmin,
  options: HomeRowCountOptions = {},
): Promise<HomeRowCounts> {
  const tables = await admin.rows<{ name: string }>(
    "SELECT format('%I.%I', schemaname, relname) AS name FROM pg_stat_user_tables WHERE schemaname = 'home' AND relname NOT IN ('system_categories', 'equipment_categories') ORDER BY relname COLLATE \"C\"",
  );
  let home = 0;
  for (const table of tables) {
    // the names come from the catalog, never from input
    const [row] = await admin.rows<{ n: string }>(`SELECT count(*)::text AS n FROM ${table.name}`);
    home += Number(row?.n ?? '0');
  }
  const [audit] = await admin.rows<{ n: string }>(
    'SELECT count(*)::text AS n FROM platform.audit_events',
  );
  const [idempotency] = await admin.rows<{ n: string }>(
    options.excludeConsumerMarkers === true
      ? "SELECT count(*)::text AS n FROM platform.idempotency_records WHERE operation NOT LIKE 'event-consumer:%'"
      : 'SELECT count(*)::text AS n FROM platform.idempotency_records',
  );
  const [outbox] = await admin.rows<{ n: string }>(
    'SELECT count(*)::text AS n FROM platform.outbox_events',
  );
  return {
    home,
    audit: Number(audit?.n ?? '0'),
    idempotency: Number(idempotency?.n ?? '0'),
    outbox: Number(outbox?.n ?? '0'),
  };
}

/** The audit rows of one property, oldest first. */
export interface AuditRow extends Record<string, unknown> {
  readonly actor_type: string;
  readonly actor_id: string;
  readonly action: string;
  readonly resource_type: string | null;
  readonly resource_id: string | null;
  readonly before_summary: unknown;
  readonly after_summary: unknown;
  readonly correlation_id: string | null;
  readonly request_id: string | null;
}

export function auditRows(api: IdentityApi, propertyId: string): Promise<AuditRow[]> {
  return api.admin.rows<AuditRow>(
    "SELECT actor_type, actor_id, action, resource_type, resource_id, before_summary, after_summary, correlation_id, request_id FROM platform.audit_events WHERE resource_type = 'property' AND resource_id = $1 ORDER BY occurred_at, audit_id",
    [propertyId],
  );
}
