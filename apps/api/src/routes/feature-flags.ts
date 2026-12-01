import { definePermission } from '@fixora/platform-auth';
import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { MAX_FLAG_KEY_LENGTH } from '@fixora/platform-feature-flags';
import {
  FEATURE_FLAG_APPROVER_INELIGIBLE,
  FEATURE_FLAG_NOT_DECLARED,
  FEATURE_FLAG_PROPOSER_INELIGIBLE,
  FEATURE_FLAG_REASON_REQUIRED,
  FEATURE_FLAG_REQUEST_INVALID,
  FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED,
  FEATURE_FLAG_ROLLOUT_NOT_FOUND,
  FEATURE_FLAG_SECOND_PERSON_REQUIRED,
  FEATURE_FLAG_TRANSITION_NOT_ALLOWED,
  type FeatureFlagListDto,
  type FlagCommandResult,
  type FlagCommands,
} from '@fixora/platform-feature-flags/store';
import type { JsonValue } from '@fixora/shared-types';

import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteDefinition,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';

/**
 * The feature flag administration routes (FIX-PLAT-010, plan decisions D-9 to D-12; founder round
 * 27: OD-W9-18 option A as adopted, and a second staff member approves each flag change). Four
 * routes under `/api/v1/manage/feature-flags`, held by `platform_admin` only (migration
 * `identity-feature-flag-permissions`; `ops_agent` holds none). The second-person shape is the
 * staff role change's (FIX-ID-009): a rollout is proposed by one person (`POST .../rollouts`, the
 * route of API & Contract Specification section 18) and approved or declined by another
 * (`POST .../rollouts/{rolloutId}/approve` and `/decline`, named as the role change's
 * `/role-change-requests/{requestId}/approve` and `/decline`). Proposing and approving change a
 * governed value, so both are staff power actions (two factors, the staff session and a sign-in
 * within 15 minutes: OD-W8-24 A, as the role change's propose and approve); a decline changes
 * nothing and is not. Every mutation is idempotent and runs its one command in the request
 * transaction, which writes only `platform` rows: the flag tables, the audit row and the
 * idempotency record. The list is a read of declared flags in its own transaction.
 */

const OWNER = 'FIX-PLAT-010';

export const FEATURE_FLAG_READ = definePermission({
  key: 'feature-flag.read',
  owner: OWNER,
  description:
    'List the flags declared in code with their current version, rules and open rollout (GET /manage/feature-flags).',
});

export const FEATURE_FLAG_PROPOSE = definePermission({
  key: 'feature-flag.propose',
  owner: OWNER,
  description:
    'Propose a change or a rollback of a flag state, with the expected version and a reason (privileged; founder round 27).',
});

export const FEATURE_FLAG_DECIDE = definePermission({
  key: 'feature-flag.decide',
  owner: OWNER,
  description:
    "Approve (applying it as the flag's next version) or decline a proposed flag rollout, with a reason; never one's own proposal (privileged; founder round 27).",
});

/** The permissions this module declares, in the shape the authorization matrix reads. */
export const FEATURE_FLAG_PERMISSIONS = Object.freeze([
  Object.freeze({ permission: FEATURE_FLAG_READ, resourceType: null }),
  Object.freeze({ permission: FEATURE_FLAG_PROPOSE, resourceType: null }),
  Object.freeze({ permission: FEATURE_FLAG_DECIDE, resourceType: null }),
]);

export interface FeatureFlagRoutesOptions {
  /** The staff list of the declared flags, in its own transaction. */
  readonly listFeatureFlags: () => Promise<FeatureFlagListDto>;
  /** The governed write path over the process's flag catalog. */
  readonly commands: FlagCommands;
}

/** The flag key grammar of `defineFlag` (upper snake case), checked before anything is authorised. */
const FLAG_KEY = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function invalid(field: string): AppError {
  return new AppError(FEATURE_FLAG_REQUEST_INVALID, { details: { fields: [field] } });
}

function flagKey(request: ApiRequest): string {
  const value = request.params.flagKey;
  if (value === undefined || value.length > MAX_FLAG_KEY_LENGTH || !FLAG_KEY.test(value)) {
    throw invalid('flag_key');
  }
  return value;
}

function rolloutId(request: ApiRequest): string {
  const value = request.params.rolloutId;
  if (value === undefined || !UUID.test(value)) throw invalid('feature_flag_rollout_id');
  return value;
}

function actor(request: ApiRequest): { readonly type: 'user'; readonly userId: string } {
  const resolved = request.actor;
  if (resolved?.kind !== 'user') {
    throw new Error('a feature flag route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: resolved.id });
}

function transactionOf(request: ApiRequest): Transaction {
  if (request.transaction === undefined) {
    throw new Error('a feature flag command was reached without its request transaction');
  }
  return request.transaction;
}

function answer(result: FlagCommandResult): ApiResponse {
  return {
    status: result.outcome === 'created' ? 201 : 200,
    data: result.data as unknown as JsonValue,
  };
}

/** What every decision on a rollout can answer. */
const DECIDE_ERRORS = Object.freeze([
  FEATURE_FLAG_REQUEST_INVALID,
  FEATURE_FLAG_REASON_REQUIRED,
  FEATURE_FLAG_NOT_DECLARED,
  FEATURE_FLAG_ROLLOUT_NOT_FOUND,
  FEATURE_FLAG_TRANSITION_NOT_ALLOWED,
]);

export function featureFlagRoutes(options: FeatureFlagRoutesOptions): RouteDefinition[] {
  const { listFeatureFlags, commands } = options;
  // the path is checked before authorisation (as pathId of the identity routes), so a malformed
  // key or id is a 400 for every caller and nothing runs
  const onFlag = (request: ApiRequest) => {
    flagKey(request);
    return undefined;
  };
  const onRollout = (request: ApiRequest) => {
    flagKey(request);
    rolloutId(request);
    return undefined;
  };
  return [
    defineRoute({
      method: 'GET',
      path: `${API_PREFIX}/manage/feature-flags`,
      operationId: 'listFeatureFlags',
      auth: 'authenticated',
      access: staffAccess({ permission: FEATURE_FLAG_READ }),
      errors: [],
      handle: async () => ({
        status: 200,
        data: (await listFeatureFlags()) as unknown as JsonValue,
      }),
    }),
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/manage/feature-flags/:flagKey/rollouts`,
      operationId: 'proposeFeatureFlagRollout',
      auth: 'authenticated',
      body: 'json',
      idempotency: 'required',
      access: staffAccess(
        { permission: FEATURE_FLAG_PROPOSE, resource: onFlag },
        { powerAction: true },
      ),
      errors: [
        FEATURE_FLAG_REQUEST_INVALID,
        FEATURE_FLAG_REASON_REQUIRED,
        FEATURE_FLAG_NOT_DECLARED,
        FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED,
        FEATURE_FLAG_TRANSITION_NOT_ALLOWED,
        VERSION_CONFLICT,
      ],
      handle: async (request) =>
        answer(
          await commands.proposeFlagRollout(transactionOf(request), {
            actor: actor(request),
            flagKey: flagKey(request),
            body: request.body,
          }),
        ),
    }),
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/manage/feature-flags/:flagKey/rollouts/:rolloutId/approve`,
      operationId: 'approveFeatureFlagRollout',
      auth: 'authenticated',
      body: 'json',
      idempotency: 'required',
      access: staffAccess(
        { permission: FEATURE_FLAG_DECIDE, resource: onRollout },
        { powerAction: true },
      ),
      errors: [
        ...DECIDE_ERRORS,
        FEATURE_FLAG_SECOND_PERSON_REQUIRED,
        FEATURE_FLAG_PROPOSER_INELIGIBLE,
        FEATURE_FLAG_APPROVER_INELIGIBLE,
        VERSION_CONFLICT,
      ],
      handle: async (request) =>
        answer(
          await commands.approveFlagRollout(transactionOf(request), {
            actor: actor(request),
            flagKey: flagKey(request),
            rolloutId: rolloutId(request),
            body: request.body,
          }),
        ),
    }),
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/manage/feature-flags/:flagKey/rollouts/:rolloutId/decline`,
      operationId: 'declineFeatureFlagRollout',
      auth: 'authenticated',
      body: 'json',
      idempotency: 'required',
      access: staffAccess({ permission: FEATURE_FLAG_DECIDE, resource: onRollout }),
      errors: DECIDE_ERRORS,
      handle: async (request) =>
        answer(
          await commands.declineFlagRollout(transactionOf(request), {
            actor: actor(request),
            flagKey: flagKey(request),
            rolloutId: rolloutId(request),
            body: request.body,
          }),
        ),
    }),
  ];
}
