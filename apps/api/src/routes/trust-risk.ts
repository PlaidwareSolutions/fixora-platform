import {
  COMPLAINT_ADVANCE,
  COMPLAINT_CATEGORIES_NOT_APPROVED,
  COMPLAINT_CATEGORY_NOT_LISTED,
  COMPLAINT_NOT_FOUND,
  COMPLAINT_OPEN,
  COMPLAINT_READ,
  COMPLAINT_TRANSITION_INVALID,
  COMPLAINT_WORK_ORDER_UNKNOWN,
  CLAIM_DECIDE,
  CLAIM_DECISION_SEPARATION_REQUIRED,
  CLAIM_WITHDRAWAL_SEPARATION_REQUIRED,
  CLAIM_EVIDENCE_ALREADY_RECORDED,
  CLAIM_EVIDENCE_REFERENCE_UNKNOWN,
  CLAIM_INCIDENT_MISMATCH,
  CLAIM_INCIDENT_UNKNOWN,
  CLAIM_NOT_FOUND,
  CLAIM_OPEN,
  CLAIM_OUTCOMES_NOT_APPROVED,
  CLAIM_OUTCOME_NOT_LISTED,
  CLAIM_PROGRESS,
  CLAIM_READ,
  CLAIM_TRANSITION_INVALID,
  CLAIM_WORK_ORDER_UNKNOWN,
  ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH,
  ELIGIBILITY_BLOCK_ALREADY_ACTIVE,
  ELIGIBILITY_BLOCK_CREATE,
  ELIGIBILITY_BLOCK_NOT_FOUND,
  ELIGIBILITY_BLOCK_READ,
  ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN,
  ELIGIBILITY_BLOCK_TRANSITION_INVALID,
  FRAUD_SIGNAL_READ,
  INCIDENT_NOT_FOUND,
  INCIDENT_OCCURRED_AT_INVALID,
  INCIDENT_OPEN,
  INCIDENT_READ,
  INCIDENT_REASONS_NOT_APPROVED,
  INCIDENT_REASON_NOT_LISTED,
  INCIDENT_WORK_ORDER_UNKNOWN,
  MANUAL_OVERRIDE_CREATE,
  MANUAL_OVERRIDE_READ,
  OVERRIDE_CONTRACTOR_PERSON_REFUSED,
  OVERRIDE_SCOPE_UNKNOWN,
  POLICY_APPROVAL_SEPARATION_REQUIRED,
  POLICY_CONTEXT_INVALID,
  POLICY_TEST_VALUES_NOT_PERMITTED,
  POLICY_DECISION_NOT_FOUND,
  POLICY_DECISION_READ,
  POLICY_EFFECTIVE_WINDOW_INVALID,
  POLICY_NOT_DECLARED,
  POLICY_PREVIEW,
  POLICY_SCOPE_CONFLICT,
  POLICY_SOURCE_UNAVAILABLE,
  POLICY_UNRESOLVED,
  POLICY_SCOPE_INVALID,
  POLICY_VERSION_ACTIVATE,
  POLICY_VERSION_APPROVE,
  POLICY_VERSION_CREATE,
  POLICY_VERSION_IMMUTABLE,
  POLICY_VERSION_NOT_FOUND,
  POLICY_VERSION_READ,
  POLICY_VERSION_RETIRE,
  POLICY_VERSION_TRANSITION_INVALID,
  POLICY_VERSION_VALIDATE,
  POLICY_VERSION_VALUES_INVALID,
  RETENTION_HOLD_NOT_FOUND,
  RETENTION_HOLD_PLACE,
  RETENTION_HOLD_READ,
  RETENTION_HOLD_RELEASE,
  RETENTION_HOLD_SUBJECT_UNKNOWN,
  RETENTION_HOLD_TRANSITION_INVALID,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_FINDING_READ,
  RISK_INPUT_SOURCE_UNAVAILABLE,
  RISK_REQUEST_INVALID,
  RISK_TRANSITION_REASON_REQUIRED,
  RISK_WRITE_REJECTED,
  type ScopeNode,
  type TrustRiskApplication,
  type TrustRiskUserActor,
  eligibilityBlockCreatedResponse,
  overrideEligibilityBlockResponse,
} from '@fixora/domain-trust-risk/application';
import {
  AUTH_FORBIDDEN,
  type AuthorizationResource,
  type PermissionDefinition,
  authorize,
} from '@fixora/platform-auth';
import type { AppEnvironment } from '@fixora/platform-config';
import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, type ErrorDefinition, isAppError } from '@fixora/platform-errors';
import { NOOP_TELEMETRY, type Telemetry, defineCounter } from '@fixora/platform-observability';
import { type JsonValue, isRecord } from '@fixora/shared-types';

import type { BlockSubjectReader } from '../composition/block-subject.js';
import type { HoldSubjectReader } from '../composition/hold-subject.js';
import type { IncidentWorkOrderReader } from '../composition/incident-work-order.js';
import type { OverrideScopeReader } from '../composition/override-scope.js';
import type { SoleHolderQuery } from '../composition/trust-risk.js';
import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteAccess,
  type RouteDefinition,
  type RouteHandler,
  type RouteInput,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';

/**
 * The Trust & Risk authoring routes under `/api/v1/manage/` (FIX-RISK-005 decisions D2 to D9; the
 * plan's section 1.2.1 route table; API & Contract Specification section 18). Every route declares
 * `access` (ADR-0011 S5): the permission and the resource the pipeline authorises before any
 * transaction opens; the handler never authorises again. Every mutation is idempotent (FIX-API-003:
 * keys honoured for 30 days, FD-14 statement 8) and runs its one FIX-RISK-002 command in the request
 * transaction, which writes the `risk` schema plus the platform audit, outbox and idempotency rows
 * only (ADR-0011 T1; PE-20, PE-21). Every transition and the hold release is version-checked
 * (FIX-API-004).
 *
 * **Two facts arrive as command input, never through a Trust & Risk port (ADR-0011 S4).** The
 * create route reads a Market or Service Region scope's existence and full path from Home
 * Intelligence's geography query (`geography`, on the decision pool: P1; ADR-0010 PE-2, PE-3,
 * PE-15); the approve route reads whether the approver is the sole `ACTIVE` holder of
 * `policy-version.approve` (`isSoleActivePlatformHolder`, on every approval in every environment,
 * reading R-3) and passes it with the configured environment (OD-0010-1). A failed, timed-out or
 * malformed read fails closed with `RISK_INPUT_SOURCE_UNAVAILABLE` and nothing is written (S6); an
 * unknown node is `POLICY_SCOPE_INVALID` `unknown-node`.
 *
 * **404 for a decision or hold the caller may not read (D5; reading R-1).** On the decision read the
 * resource function first authorises `policy-decision.read` on the decision and on the release
 * route `retention-hold.read`; a deny answers the owner's not-found code, the same code, status and
 * body as an unknown id. Versions are not hidden. An authoriser outage passes unchanged
 * (`AUTH_AUTHORIZER_UNAVAILABLE`).
 *
 * **Refusals are counted (D9):** `trust_risk.route.refused{operation, error_code}` for every
 * `AppError` a handler or resource function raises; telemetry never changes an outcome. The retire
 * route counts a committed retirement (`trust_risk.policy_version.retired{path=command}`) after its
 * transaction commits, never an abandonment, a rollback or a replay (FIX-RISK-004 hand-off H-3).
 */

/** Refusals of the Trust & Risk routes by route and stable code (decision D9). */
export const TRUST_RISK_ROUTE_REFUSED = defineCounter({
  name: 'trust_risk.route.refused',
  unit: '1',
  description:
    'Trust & Risk authoring requests refused by a handler or resource function, by operation id and stable error code',
  labels: ['operation', 'error_code'],
});

/** The geography answer the create route reads (Home Intelligence `getGeographyPath`). */
export type GeographyLookup = (id: string) => Promise<unknown>;

export interface TrustRiskRoutesOptions {
  /** The composition-root entry the bootstrap composed (D1). */
  readonly application: TrustRiskApplication;
  /** Built by the bootstrap over Home Intelligence's facade on the decision pool (D3). */
  readonly geography: GeographyLookup;
  /** C-10: whether Supply holds the trade and has not retired it. */
  readonly activeTrade: (tradeId: string) => Promise<boolean>;
  /**
   * Built by the bootstrap over the Customer & Identity facade's `isSoleActivePlatformHolder` on
   * the decision pool (D4); advisory, and the route fails closed.
   */
  readonly isSoleActivePlatformHolder: SoleHolderQuery;
  /**
   * Built by the bootstrap over Trust & Risk's block read, Customer & Identity's memberships and
   * Marketplace Supply's technician facade, all on the decision pool (FIX-RISK-012 D-7); answers
   * `null` for anything it cannot show, which the command refuses.
   */
  readonly overrideScope: OverrideScopeReader;
  /**
   * Built by the bootstrap over Service Execution's facade on the decision pool (FIX-RISK-007 D-7):
   * the work order and service request ids an incident names, or `undefined` for an unknown work
   * order; a rejection is a failed read and the route fails closed. The complaint open route reads
   * the same facts through it (FIX-RISK-008 D-10), and so do the claim open and evidence routes
   * (FIX-RISK-009 D-6).
   */
  readonly incidentWorkOrder: IncidentWorkOrderReader;
  /**
   * Built by the bootstrap over Marketplace Supply's facade on the decision pool (FIX-RISK-014 D-4):
   * whether the technician or contractor a staff block names exists; a rejection is a failed read and
   * the create route fails closed.
   */
  readonly blockSubject: BlockSubjectReader;
  /**
   * Built by the bootstrap over the Customer & Identity and Home Intelligence facades on the decision
   * pool (FIX-RISK-005, amendment of 2027-01-02): whether the person or home a new hold names exists;
   * a rejection is a failed read and the place route fails closed.
   */
  readonly holdSubject: HoldSubjectReader;
  /** The deployment environment from configuration (`APP_ENV`). */
  readonly environment: AppEnvironment;
  /** The refusal counter's telemetry; no-op when absent. */
  readonly telemetry?: Telemetry;
}

/** The five complaint step routes (FIX-RISK-008 D-11): the path segment and the command it runs. */
const COMPLAINT_STEP_ROUTES = Object.freeze([
  ['triage', 'triageComplaint'],
  ['investigate', 'startComplaintInvestigation'],
  ['propose-resolution', 'proposeComplaintResolution'],
  ['resolve', 'resolveComplaint'],
  ['close', 'closeComplaint'],
] as const);

const VERSION_COMMAND_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  RISK_REQUEST_INVALID,
  POLICY_VERSION_NOT_FOUND,
  VERSION_CONFLICT,
  POLICY_VERSION_TRANSITION_INVALID,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_WRITE_REJECTED,
]);

function unavailable(
  source: 'geography' | 'trade' | 'sole-holder' | 'work-order' | 'subject',
  cause: unknown,
): AppError {
  return new AppError(RISK_INPUT_SOURCE_UNAVAILABLE, {
    details: { source },
    ...(cause === undefined ? {} : { cause }),
  });
}

function unknownNode(): AppError {
  return new AppError(POLICY_SCOPE_INVALID, { details: { reason: 'unknown-node' } });
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * The scope `CreatePolicyVersion` stores (D3): the full geography path of the one node the body
 * names. Country and state have no owning domain and pass as given, for `PolicyScope` to check
 * their form (PE-1). A Market or Service Region is read from Home Intelligence at command time,
 * never cached: `{ found: false }` or another level is `unknown-node`; a rejection or an answer
 * that is not a well-formed path of that node is `RISK_INPUT_SOURCE_UNAVAILABLE`.
 */
export async function policyScopeFor(
  node: ScopeNode,
  geography: GeographyLookup,
): Promise<{ readonly geography: Readonly<Record<string, string>> }> {
  switch (node.kind) {
    case 'global':
      return { geography: {} };
    case 'country':
      return { geography: { country: node.country } };
    case 'state':
      return { geography: { country: node.country, state: node.state } };
    case 'market':
    case 'service_region':
      break;
  }
  let answer: unknown;
  try {
    answer = await geography(node.id);
  } catch (error) {
    throw unavailable('geography', error);
  }
  if (!isRecord(answer) || typeof answer.found !== 'boolean') {
    throw unavailable('geography', new Error('the geography answer is malformed'));
  }
  if (!answer.found) throw unknownNode();
  if (answer.level !== node.kind) throw unknownNode();
  const path: unknown = answer.path;
  const malformed = (): AppError =>
    unavailable('geography', new Error('the geography path is malformed'));
  if (!isRecord(path) || !isText(path.country) || !isText(path.state) || !isText(path.market)) {
    throw malformed();
  }
  if (node.kind === 'market') {
    if (path.market !== node.id || path.serviceRegion !== undefined) throw malformed();
    return { geography: { country: path.country, state: path.state, market: path.market } };
  }
  if (path.serviceRegion !== node.id) throw malformed();
  return {
    geography: {
      country: path.country,
      state: path.state,
      market: path.market,
      serviceRegion: path.serviceRegion,
    },
  };
}

/**
 * The trade of a scope (C-10; ADR-0010 PE-2 as amended): an id Supply holds and has not retired, read at
 * command time like the geography. An unknown or retired one is `unknown-node`, a failed or malformed
 * read `RISK_INPUT_SOURCE_UNAVAILABLE`. Whether the policy takes a trade at all is the command's check.
 */
export async function tradeScopeFor(
  trade: string | undefined,
  activeTrade: (tradeId: string) => Promise<boolean>,
): Promise<{ readonly trade?: string }> {
  if (trade === undefined) return {};
  let known: unknown;
  try {
    known = await activeTrade(trade);
  } catch (error) {
    throw unavailable('trade', error);
  }
  if (typeof known !== 'boolean') {
    throw unavailable('trade', new Error('the trade answer is malformed'));
  }
  if (!known) throw unknownNode();
  return { trade };
}

/** The acting User; the pipeline refused an unregistered principal on every Trust & Risk route. */
function actingUser(request: ApiRequest): TrustRiskUserActor {
  const actor = request.actor;
  if (actor?.kind !== 'user') {
    // createRequestListener makes this unreachable on a route without allowUnregistered
    throw new Error('a trust and risk route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', id: actor.id });
}

function transactionOf(request: ApiRequest): Transaction {
  if (request.transaction === undefined) {
    // defineRoute and the pipeline make this unreachable on an idempotent route
    throw new Error('a trust and risk command was reached without its request transaction');
  }
  return request.transaction;
}

function expectedVersionOf(request: ApiRequest): number {
  if (request.expectedVersion === undefined) {
    // the pipeline makes this unreachable on a route with concurrency 'expected-version'
    throw new Error('a trust and risk transition was reached without its expected version');
  }
  return request.expectedVersion;
}

function ok(data: unknown, status: 200 | 201 = 200): ApiResponse {
  return { status, data: data as JsonValue };
}

export function trustRiskRoutes(options: TrustRiskRoutesOptions): RouteDefinition[] {
  if (!isRecord(options)) throw new TypeError('trustRiskRoutes: options must be an object');
  const {
    application,
    geography,
    isSoleActivePlatformHolder,
    overrideScope,
    incidentWorkOrder,
    blockSubject,
    holdSubject,
    environment,
    activeTrade,
  } = options;
  if (typeof geography !== 'function') {
    throw new TypeError('trustRiskRoutes: geography must be a function');
  }
  if (typeof activeTrade !== 'function') {
    throw new TypeError('trustRiskRoutes: activeTrade must be a function');
  }
  if (typeof isSoleActivePlatformHolder !== 'function') {
    throw new TypeError('trustRiskRoutes: isSoleActivePlatformHolder must be a function');
  }
  if (typeof overrideScope !== 'function') {
    throw new TypeError('trustRiskRoutes: overrideScope must be a function');
  }
  if (typeof incidentWorkOrder !== 'function') {
    throw new TypeError('trustRiskRoutes: incidentWorkOrder must be a function');
  }
  if (typeof blockSubject !== 'function') {
    throw new TypeError('trustRiskRoutes: blockSubject must be a function');
  }
  if (typeof holdSubject !== 'function') {
    throw new TypeError('trustRiskRoutes: holdSubject must be a function');
  }
  const { commands, queries, requests, observations } = application;
  const refused = (options.telemetry ?? NOOP_TELEMETRY).counter(TRUST_RISK_ROUTE_REFUSED);

  function counted<A extends unknown[], R>(
    operationId: string,
    work: (...args: A) => Promise<R> | R,
  ): (...args: A) => Promise<R> {
    return async (...args: A) => {
      try {
        return await work(...args);
      } catch (error) {
        if (isAppError(error)) {
          try {
            refused.add(1, { operation: operationId, error_code: error.code });
          } catch {
            // telemetry never changes an outcome
          }
        }
        throw error;
      }
    };
  }

  type ResourceFn = NonNullable<RouteAccess['resource']>;

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: PermissionDefinition;
    readonly resource?: ResourceFn;
    readonly versioned?: boolean;
    /** FIX-SEC-004 D6: a staff power action of OD-HO-001-04 item 6 (needs a recent sign-in). */
    readonly powerAction?: boolean;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: RouteHandler;
    /** FIX-RISK-014 D-8: a POST that changes nothing takes no key and no request transaction. */
    readonly readOnly?: boolean;
  }): RouteDefinition {
    const mutation = input.method === 'POST' && input.readOnly !== true;
    const resource = input.resource;
    // every route here is under /manage: a staff route (FIX-SEC-004 Part 1)
    const access: RouteAccess = staffAccess(
      {
        permission: input.permission,
        ...(resource === undefined
          ? {}
          : { resource: counted(input.operationId, (request: ApiRequest) => resource(request)) }),
      },
      { powerAction: input.powerAction === true },
    );
    const definition: RouteInput = {
      method: input.method,
      path: `${API_PREFIX}/manage${input.path}`,
      operationId: input.operationId,
      auth: 'authenticated',
      ...(mutation ? { body: 'json' as const, idempotency: 'required' as const } : {}),
      ...(input.method === 'POST' && !mutation ? { body: 'json' as const } : {}),
      ...(input.versioned === true ? { concurrency: 'expected-version' as const } : {}),
      access,
      errors: input.errors,
      handle: counted(input.operationId, input.handle),
    };
    return defineRoute(definition);
  }

  const versionId = (request: ApiRequest): string =>
    requests.id(request.params.versionId, 'policy_version_id');
  const onVersion = (request: ApiRequest): AuthorizationResource =>
    Object.freeze({ type: 'policy_version', id: versionId(request) });

  /** D5: the decision, after `policy-decision.read` on it; a deny is its not-found answer. */
  async function visibleDecision(request: ApiRequest): Promise<AuthorizationResource> {
    const resource: AuthorizationResource = Object.freeze({
      type: 'policy_decision',
      id: requests.id(request.params.decisionId, 'policy_decision_id'),
    });
    await visibleOr(request, POLICY_DECISION_READ, resource, POLICY_DECISION_NOT_FOUND);
    return resource;
  }

  /** D5: the hold, after `retention-hold.read` (no resource type); a deny is its not-found answer. */
  async function visibleHold(request: ApiRequest): Promise<AuthorizationResource> {
    const resource: AuthorizationResource = Object.freeze({
      type: 'retention_hold',
      id: requests.id(request.params.holdId, 'retention_hold_id'),
    });
    await visibleOr(request, RETENTION_HOLD_READ, undefined, RETENTION_HOLD_NOT_FOUND);
    return resource;
  }

  async function visibleOr(
    request: ApiRequest,
    permission: PermissionDefinition,
    resource: AuthorizationResource | undefined,
    notFound: ErrorDefinition,
  ): Promise<void> {
    try {
      await authorize(
        {
          principal: request.principal,
          permission,
          ...(resource === undefined ? {} : { resource }),
        },
        { authorizer: request.authorizer },
      );
    } catch (error) {
      if (isAppError(error) && error.code === AUTH_FORBIDDEN.code) throw new AppError(notFound);
      throw error;
    }
  }

  /**
   * FIX-RISK-009 D-6 (ADR-0011 S4, S6, P1): the work order a claim or an evidence reference names,
   * read from Service Execution's facade on the decision pool before the command; `unknown` is the
   * caller's refusal, a rejected, mismatched or malformed answer fails closed, and nothing is written.
   */
  async function workOrderFacts(
    workOrderId: string,
    unknown: () => AppError,
  ): Promise<{ readonly workOrderId: string; readonly serviceRequestId: string }> {
    let facts: Awaited<ReturnType<IncidentWorkOrderReader>>;
    try {
      facts = await incidentWorkOrder(workOrderId);
    } catch (error) {
      throw unavailable('work-order', error);
    }
    if (facts === undefined) throw unknown();
    if (
      !isRecord(facts) ||
      facts.workOrderId !== workOrderId ||
      typeof facts.serviceRequestId !== 'string'
    ) {
      throw unavailable('work-order', new Error('the work order answer is malformed'));
    }
    return facts;
  }

  /** The claim steps without content share their errors (D-2, D-7). */
  const CLAIM_STEP_ERRORS: readonly ErrorDefinition[] = Object.freeze([
    RISK_REQUEST_INVALID,
    CLAIM_NOT_FOUND,
    VERSION_CONFLICT,
    CLAIM_TRANSITION_INVALID,
    RISK_ACTOR_NOT_PERMITTED,
    RISK_WRITE_REJECTED,
  ]);

  /** FIX-RISK-009 D-15: the claim routes (nine since the withdrawal); staff only. */
  function claimRoutes(): RouteDefinition[] {
    const claimId = (request: ApiRequest): string =>
      requests.id(request.params.claimId, 'claim_id');
    const step = (
      path: string,
      operationId: string,
      command: 'submitClaimForReview' | 'startClaimRemediation' | 'closeClaim',
    ): RouteDefinition =>
      route({
        method: 'POST',
        path: `/claims/:claimId/${path}`,
        operationId,
        permission: CLAIM_PROGRESS,
        versioned: true,
        // OD-RISK-009-03 (3), decided in founder round 25 (2026-11-28): closing a claim releases its
        // payout hold (FIX-COM-004) and needs a sign-in within 15 minutes in every environment
        ...(command === 'closeClaim' ? { powerAction: true } : {}),
        errors: CLAIM_STEP_ERRORS,
        handle: async (request) => {
          const id = claimId(request);
          requests.claimStep(request.body);
          return ok(
            await commands[command](transactionOf(request), {
              claimId: id,
              expectedVersion: expectedVersionOf(request),
              operationId: crypto.randomUUID(),
              actor: actingUser(request),
            }),
          );
        },
      });
    return [
      route({
        method: 'POST',
        path: '/claims',
        operationId: 'openClaim',
        // OD-W6-16 placeholder: staff only; not on the OD-HO-001-04 item 6 power-action list
        permission: CLAIM_OPEN,
        errors: [
          RISK_REQUEST_INVALID,
          CLAIM_WORK_ORDER_UNKNOWN,
          CLAIM_INCIDENT_UNKNOWN,
          CLAIM_INCIDENT_MISMATCH,
          RISK_INPUT_SOURCE_UNAVAILABLE,
          RISK_ACTOR_NOT_PERMITTED,
          RISK_WRITE_REJECTED,
        ],
        handle: async (request) => {
          const body = requests.openClaim(request.body);
          const facts = await workOrderFacts(
            body.workOrderId,
            () => new AppError(CLAIM_WORK_ORDER_UNKNOWN),
          );
          return ok(
            await commands.openClaim(transactionOf(request), {
              workOrderId: facts.workOrderId,
              serviceRequestId: facts.serviceRequestId,
              incidentId: body.incidentId,
              // each handler run is one operation; a replay of the request is the idempotency
              // record's (FIX-API-003), never a second handler run
              operationId: crypto.randomUUID(),
              actor: actingUser(request),
            }),
            201,
          );
        },
      }),
      route({
        method: 'POST',
        path: '/claims/:claimId/evidence',
        operationId: 'recordClaimEvidence',
        permission: CLAIM_PROGRESS,
        errors: [
          RISK_REQUEST_INVALID,
          CLAIM_NOT_FOUND,
          CLAIM_TRANSITION_INVALID,
          CLAIM_EVIDENCE_REFERENCE_UNKNOWN,
          CLAIM_INCIDENT_MISMATCH,
          CLAIM_EVIDENCE_ALREADY_RECORDED,
          RISK_INPUT_SOURCE_UNAVAILABLE,
          RISK_ACTOR_NOT_PERMITTED,
          RISK_WRITE_REJECTED,
        ],
        handle: async (request) => {
          const id = claimId(request);
          const body = requests.claimEvidence(request.body);
          // a work order reference is checked here through the facade; an incident by the command
          if (body.kind === 'WORK_ORDER') {
            await workOrderFacts(
              body.referenceId,
              () =>
                new AppError(CLAIM_EVIDENCE_REFERENCE_UNKNOWN, { details: { kind: 'WORK_ORDER' } }),
            );
          }
          return ok(
            await commands.recordClaimEvidence(transactionOf(request), {
              claimId: id,
              kind: body.kind,
              referenceId: body.referenceId,
              operationId: crypto.randomUUID(),
              actor: actingUser(request),
            }),
            201,
          );
        },
      }),
      step('review', 'submitClaimForReview', 'submitClaimForReview'),
      route({
        method: 'POST',
        path: '/claims/:claimId/decision',
        operationId: 'decideClaim',
        permission: CLAIM_DECIDE,
        versioned: true,
        // OD-RISK-009-03 (3), decided in founder round 25 (2026-11-28): deciding a claim needs a
        // sign-in within 15 minutes in every environment
        powerAction: true,
        errors: [
          ...CLAIM_STEP_ERRORS,
          CLAIM_DECISION_SEPARATION_REQUIRED,
          CLAIM_OUTCOMES_NOT_APPROVED,
          CLAIM_OUTCOME_NOT_LISTED,
          RISK_INPUT_SOURCE_UNAVAILABLE,
        ],
        handle: async (request) => {
          const id = claimId(request);
          const body = requests.decideClaim(request.body);
          return ok(
            await commands.decideClaim(transactionOf(request), {
              claimId: id,
              expectedVersion: expectedVersionOf(request),
              outcomeCode: body.outcomeCode,
              // OD-RISK-009-03 (founder round 25): the configured APP_ENV decides whether the
              // opener may decide; never a request field (the body parser admits none)
              environment,
              operationId: crypto.randomUUID(),
              actor: actingUser(request),
            }),
          );
        },
      }),
      step('remediation', 'startClaimRemediation', 'startClaimRemediation'),
      step('close', 'closeClaim', 'closeClaim'),
      route({
        method: 'POST',
        path: '/claims/:claimId/withdrawal',
        operationId: 'withdrawClaim',
        // founder round 25 (OD-RISK-009-04 option A); lead ruling OQ-WD-1: the progress key
        permission: CLAIM_PROGRESS,
        versioned: true,
        // lead ruling OQ-WD-2 (round 25 item 3, "decide or close a claim"): a withdrawal closes the
        // claim and releases its payout hold, so it needs a sign-in within 15 minutes everywhere
        powerAction: true,
        errors: [...CLAIM_STEP_ERRORS, CLAIM_WITHDRAWAL_SEPARATION_REQUIRED],
        handle: async (request) => {
          const id = claimId(request);
          // no reason text (lead ruling OQ-WD-3): the body admits `expected_version` only
          requests.claimStep(request.body);
          return ok(
            await commands.withdrawClaim(transactionOf(request), {
              claimId: id,
              expectedVersion: expectedVersionOf(request),
              // round 25: the configured APP_ENV decides whether the opener may withdraw; never a
              // request field
              environment,
              operationId: crypto.randomUUID(),
              actor: actingUser(request),
            }),
          );
        },
      }),
      route({
        method: 'GET',
        path: '/claims/:claimId',
        operationId: 'getClaim',
        permission: CLAIM_READ,
        errors: [RISK_REQUEST_INVALID, CLAIM_NOT_FOUND],
        // D-9: the read is audited in its own transaction
        handle: async (request) =>
          ok(await queries.getClaim({ claimId: claimId(request), actor: actingUser(request) })),
      }),
      route({
        method: 'GET',
        path: '/claims',
        operationId: 'listClaims',
        permission: CLAIM_READ,
        errors: [RISK_REQUEST_INVALID],
        // D-9: one work order's claims or one state's queue, oldest first; audited with a count
        handle: async (request) =>
          ok(
            await queries.listClaims({
              filter: requests.claimQuery(request.query),
              actor: actingUser(request),
            }),
          ),
      }),
    ];
  }

  /**
   * FIX-RISK-014: the staff routes Operations and Management read and the staff block (D-1 to D-8).
   * Creating a block is a power action (OD-W8-24 A); the reads and the preview are not.
   */
  function staffRiskRoutes(): RouteDefinition[] {
    return [
      route({
        method: 'POST',
        path: '/eligibility-blocks',
        operationId: 'createEligibilityBlock',
        // D-2 (OD-W8-24 A): a new staff command on a technician's eligibility needs a sign-in
        // within 15 minutes; the founder is told with the completion report
        powerAction: true,
        permission: ELIGIBILITY_BLOCK_CREATE,
        errors: [
          RISK_REQUEST_INVALID,
          ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN,
          // review item 2: one ACTIVE manual staff block per subject (migration 0086)
          ELIGIBILITY_BLOCK_ALREADY_ACTIVE,
          RISK_TRANSITION_REASON_REQUIRED,
          RISK_INPUT_SOURCE_UNAVAILABLE,
          RISK_ACTOR_NOT_PERMITTED,
          RISK_WRITE_REJECTED,
        ],
        handle: async (request) => {
          // the body's form and the reason first (review item 1, D-3): a refusal reads nothing
          const body = requests.createBlock(request.body);
          // D-4 (ADR-0011 S4, S6, P1): the subject is read from Supply on the decision pool; unknown is
          // refused, a failed or malformed read fails closed, nothing is written
          let known: unknown;
          try {
            known = await blockSubject(body.subject);
          } catch (error) {
            throw unavailable('subject', error);
          }
          if (typeof known !== 'boolean') {
            throw unavailable('subject', new Error('the subject answer is not a boolean'));
          }
          if (!known) throw new AppError(ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN);
          return ok(
            eligibilityBlockCreatedResponse(
              await commands.createEligibilityBlock(transactionOf(request), {
                subject: body.subject,
                // FIX-RISK-010 D-4: the only reason code a person may use
                reasonCode: 'MANUAL_STAFF_BLOCK',
                reason: body.reason,
                // each handler run is one operation; a replay of the request is the idempotency
                // record's (FIX-API-003), never a second handler run
                operationId: crypto.randomUUID(),
                actor: actingUser(request),
              }),
            ),
            201,
          );
        },
      }),
      route({
        method: 'GET',
        path: '/eligibility-blocks',
        operationId: 'getEligibilityBlocks',
        permission: ELIGIBILITY_BLOCK_READ,
        errors: [RISK_REQUEST_INVALID],
        // D-6 (FIX-RISK-010 D-11): one subject's blocks, audited with a count
        handle: async (request) =>
          ok(
            await queries.getEligibilityBlocks({
              subject: requests.blockSubjectQuery(request.query),
              actor: actingUser(request),
            }),
          ),
      }),
      route({
        method: 'GET',
        path: '/manual-overrides',
        operationId: 'getOverrideHistory',
        permission: MANUAL_OVERRIDE_READ,
        errors: [RISK_REQUEST_INVALID],
        // D-6 (FIX-RISK-012 D-13): one subject's overrides without the reason text, audited
        handle: async (request) =>
          ok(
            await queries.getOverrideHistory({
              subject: requests.blockSubjectQuery(request.query),
              actor: actingUser(request),
            }),
          ),
      }),
      route({
        method: 'GET',
        path: '/policies/:policyName/versions',
        operationId: 'listPolicyVersions',
        permission: POLICY_VERSION_READ,
        errors: [RISK_REQUEST_INVALID, POLICY_NOT_DECLARED],
        // D-7: every version of one policy, without values; a name neither declared nor registered
        // is POLICY_NOT_DECLARED
        handle: async (request) =>
          ok(
            await queries.listPolicyVersions(
              requests.policyVersionsPath(request.params.policyName),
            ),
          ),
      }),
      route({
        method: 'POST',
        path: '/policies/:policyName/preview',
        operationId: 'previewPolicy',
        permission: POLICY_PREVIEW,
        // D-8 (ADR-0010 PE-22): no key, no idempotency record, no request transaction, no audit row
        readOnly: true,
        errors: [
          RISK_REQUEST_INVALID,
          POLICY_NOT_DECLARED,
          POLICY_CONTEXT_INVALID,
          POLICY_UNRESOLVED,
          POLICY_SOURCE_UNAVAILABLE,
        ],
        handle: async (request) =>
          ok(
            await queries.previewPolicy(
              requests.previewPolicy(request.params.policyName, request.body),
            ),
          ),
      }),
    ];
  }

  return [
    route({
      method: 'GET',
      path: '/policies',
      operationId: 'listPolicies',
      permission: POLICY_VERSION_READ,
      errors: [],
      handle: async () => ok(await queries.listPolicies()),
    }),
    route({
      method: 'POST',
      path: '/policies/:policyName/versions',
      operationId: 'createPolicyVersion',
      permission: POLICY_VERSION_CREATE,
      errors: [
        RISK_REQUEST_INVALID,
        POLICY_NOT_DECLARED,
        POLICY_SCOPE_INVALID,
        RISK_INPUT_SOURCE_UNAVAILABLE,
        RISK_ACTOR_NOT_PERMITTED,
        RISK_WRITE_REJECTED,
      ],
      handle: async (request) => {
        const body = requests.createVersion(request.params.policyName, request.body);
        // D3: the path is read at command time, inside the request transaction, on the decision pool
        const scope = {
          ...(await policyScopeFor(body.scope, geography)),
          ...(await tradeScopeFor(body.scope.trade, activeTrade)),
        };
        return ok(
          await commands.createPolicyVersion(transactionOf(request), {
            policyName: body.policyName,
            scope,
            values: body.values,
            effectiveFrom: body.effectiveFrom,
            effectiveTo: body.effectiveTo,
            actor: actingUser(request),
          }),
          201,
        );
      },
    }),
    route({
      method: 'GET',
      path: '/policy-versions/:versionId',
      operationId: 'getPolicyVersion',
      permission: POLICY_VERSION_READ,
      errors: [RISK_REQUEST_INVALID, POLICY_VERSION_NOT_FOUND],
      handle: async (request) => ok(await queries.getPolicyVersion(versionId(request))),
    }),
    route({
      method: 'POST',
      path: '/policy-versions/:versionId/validate',
      operationId: 'validatePolicyVersion',
      permission: POLICY_VERSION_VALIDATE,
      resource: onVersion,
      versioned: true,
      errors: [...VERSION_COMMAND_ERRORS, POLICY_VERSION_VALUES_INVALID, POLICY_NOT_DECLARED],
      handle: async (request) => {
        requests.transition('validate', request.body);
        return ok(
          await commands.validatePolicyVersion(transactionOf(request), {
            versionId: versionId(request),
            expectedVersion: expectedVersionOf(request),
            actor: actingUser(request),
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/policy-versions/:versionId/approve',
      operationId: 'approvePolicyVersion',
      powerAction: true, // OD-HO-001-04 item 6: approving policies
      permission: POLICY_VERSION_APPROVE,
      resource: onVersion,
      versioned: true,
      errors: [
        ...VERSION_COMMAND_ERRORS,
        RISK_TRANSITION_REASON_REQUIRED,
        POLICY_APPROVAL_SEPARATION_REQUIRED,
        // founder round 25: a version with TEST_ values is approved in Development and Staging only
        POLICY_TEST_VALUES_NOT_PERMITTED,
        POLICY_VERSION_VALUES_INVALID, // PE-15 as amended 2026-12-29
        RISK_INPUT_SOURCE_UNAVAILABLE,
      ],
      handle: async (request) => {
        const body = requests.transition('reasoned', request.body);
        const actor = actingUser(request);
        // D4 (reading R-3): read on every approval, in every environment; fail closed
        let sole: unknown;
        try {
          sole = await isSoleActivePlatformHolder(actor.id, POLICY_VERSION_APPROVE.key);
        } catch (error) {
          throw unavailable('sole-holder', error);
        }
        if (typeof sole !== 'boolean') {
          throw unavailable('sole-holder', new Error('the sole-holder answer is not a boolean'));
        }
        return ok(
          await commands.approvePolicyVersion(transactionOf(request), {
            versionId: versionId(request),
            expectedVersion: expectedVersionOf(request),
            reason: body.reason,
            environment,
            approverIsSoleHolder: sole,
            actor,
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/policy-versions/:versionId/activate',
      operationId: 'activatePolicyVersion',
      powerAction: true, // OD-HO-001-04 item 6: activating policies
      permission: POLICY_VERSION_ACTIVATE,
      resource: onVersion,
      versioned: true,
      errors: [
        ...VERSION_COMMAND_ERRORS,
        RISK_TRANSITION_REASON_REQUIRED,
        POLICY_SCOPE_CONFLICT,
        POLICY_EFFECTIVE_WINDOW_INVALID,
        POLICY_VERSION_IMMUTABLE,
        POLICY_VERSION_VALUES_INVALID, // PE-15 as amended 2026-12-29
        // founder round 25 (review of #494): TEST_ values activate in Development and Staging only
        POLICY_TEST_VALUES_NOT_PERMITTED,
      ],
      handle: async (request) => {
        const body = requests.transition('activate', request.body);
        return ok(
          await commands.activatePolicyVersion(transactionOf(request), {
            versionId: versionId(request),
            expectedVersion: expectedVersionOf(request),
            reason: body.reason,
            ...(body.effectiveFrom === undefined ? {} : { effectiveFrom: body.effectiveFrom }),
            ...(body.effectiveTo === undefined ? {} : { effectiveTo: body.effectiveTo }),
            environment,
            actor: actingUser(request),
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/policy-versions/:versionId/retire',
      operationId: 'retirePolicyVersion',
      powerAction: true, // founder round 8 (2026-11-08): retiring policy versions (H-S2)
      permission: POLICY_VERSION_RETIRE,
      resource: onVersion,
      versioned: true,
      errors: [
        ...VERSION_COMMAND_ERRORS,
        RISK_TRANSITION_REASON_REQUIRED,
        POLICY_SCOPE_CONFLICT,
        POLICY_EFFECTIVE_WINDOW_INVALID,
      ],
      handle: async (request) => {
        const body = requests.transition('reasoned', request.body);
        const retired = await commands.retirePolicyVersion(transactionOf(request), {
          versionId: versionId(request),
          expectedVersion: expectedVersionOf(request),
          reason: body.reason,
          actor: actingUser(request),
        });
        // D9 (H-3): a committed retirement only; never an abandonment, a rollback or a replay
        if (retired.operation === 'retire') {
          request.afterCommit?.(() => {
            observations.retiredByCommand();
          });
        }
        return ok(retired);
      },
    }),
    route({
      method: 'GET',
      path: '/policy-decisions/:decisionId',
      operationId: 'getPolicyDecision',
      permission: POLICY_DECISION_READ,
      resource: visibleDecision,
      errors: [RISK_REQUEST_INVALID, POLICY_DECISION_NOT_FOUND],
      handle: async (request) =>
        ok(
          await queries.getPolicyDecision(
            requests.id(request.params.decisionId, 'policy_decision_id'),
          ),
        ),
    }),
    route({
      method: 'POST',
      path: '/retention-holds',
      operationId: 'placeRetentionHold',
      powerAction: true, // OD-HO-001-04 item 6: placing legal holds
      permission: RETENTION_HOLD_PLACE,
      errors: [
        RISK_REQUEST_INVALID,
        RETENTION_HOLD_SUBJECT_UNKNOWN,
        RISK_INPUT_SOURCE_UNAVAILABLE,
        RISK_TRANSITION_REASON_REQUIRED,
        RISK_ACTOR_NOT_PERMITTED,
        RISK_WRITE_REJECTED,
      ],
      handle: async (request) => {
        const body = requests.placeHold(request.body);
        // ADR-0011 S4, S6, P1: the owning domain says if the subject exists; a failed read refuses
        let known: unknown;
        try {
          known = await holdSubject(body.subject);
        } catch (error) {
          throw unavailable('subject', error);
        }
        if (typeof known !== 'boolean') {
          throw unavailable('subject', new Error('the hold subject answer is malformed'));
        }
        if (!known) throw new AppError(RETENTION_HOLD_SUBJECT_UNKNOWN);
        return ok(
          await commands.placeRetentionHold(transactionOf(request), {
            subject: body.subject,
            kind: body.kind,
            reason: body.reason,
            actor: actingUser(request),
          }),
          201,
        );
      },
    }),
    route({
      method: 'POST',
      path: '/retention-holds/:holdId/release',
      operationId: 'releaseRetentionHold',
      powerAction: true, // OD-HO-001-04 item 6: releasing legal holds
      permission: RETENTION_HOLD_RELEASE,
      resource: visibleHold,
      versioned: true,
      errors: [
        RISK_REQUEST_INVALID,
        RETENTION_HOLD_NOT_FOUND,
        VERSION_CONFLICT,
        RETENTION_HOLD_TRANSITION_INVALID,
        RISK_TRANSITION_REASON_REQUIRED,
        RISK_ACTOR_NOT_PERMITTED,
        RISK_WRITE_REJECTED,
      ],
      handle: async (request) => {
        const body = requests.transition('reasoned', request.body);
        return ok(
          await commands.releaseRetentionHold(transactionOf(request), {
            holdId: requests.id(request.params.holdId, 'retention_hold_id'),
            expectedVersion: expectedVersionOf(request),
            reason: body.reason,
            actor: actingUser(request),
          }),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/retention-holds',
      operationId: 'getRetentionHolds',
      permission: RETENTION_HOLD_READ,
      errors: [RISK_REQUEST_INVALID],
      handle: async (request) =>
        ok(
          await queries.getRetentionHolds({
            subject: requests.holdQuery(request.query),
            actor: actingUser(request),
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/eligibility-blocks/:blockId/override',
      operationId: 'overrideEligibilityBlock',
      // FIX-RISK-012 D-6: a credential override needs a sign-in within 15 minutes (ADR-0014 decision 2)
      powerAction: true,
      permission: MANUAL_OVERRIDE_CREATE,
      errors: [
        RISK_REQUEST_INVALID,
        ELIGIBILITY_BLOCK_NOT_FOUND,
        ELIGIBILITY_BLOCK_TRANSITION_INVALID,
        ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH,
        OVERRIDE_CONTRACTOR_PERSON_REFUSED,
        OVERRIDE_SCOPE_UNKNOWN,
        RISK_TRANSITION_REASON_REQUIRED,
        RISK_ACTOR_NOT_PERMITTED,
        RISK_WRITE_REJECTED,
      ],
      handle: async (request) => {
        const blockId = requests.id(request.params.blockId, 'block_id');
        const body = requests.overrideBlock(request.body);
        const actor = actingUser(request);
        // D-7 (ADR-0011 S4, P1): who the caller acts for, read on the decision pool; `null` is
        // refused by the command as `OVERRIDE_SCOPE_UNKNOWN`
        const scope = await overrideScope({ actorId: actor.id, blockId });
        const authentication =
          request.principal.kind === 'authenticated' ? request.principal.authentication : undefined;
        return ok(
          overrideEligibilityBlockResponse(
            await commands.createManualOverride(transactionOf(request), {
              kind: 'ELIGIBILITY_BLOCK_CLEAR',
              blockId,
              clearReasonCode: body.clearReasonCode,
              reason: body.reason,
              // each handler run is one operation; a replay of the request is the idempotency
              // record's (FIX-API-003), never a second handler run
              operationId: crypto.randomUUID(),
              scope,
              // D-6: the command re-checks the time the pipeline already enforced
              signedInAt: authentication?.authenticatedAt,
              actor,
            }),
          ),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/risk-findings',
      operationId: 'listRiskQueue',
      permission: RISK_FINDING_READ,
      errors: [],
      // FIX-RISK-006 D-10: the findings waiting for a person; the read is audited, with a count
      handle: async (request) => ok(await queries.listRiskQueue({ actor: actingUser(request) })),
    }),
    route({
      method: 'POST',
      path: '/incidents',
      operationId: 'openIncident',
      // FIX-RISK-007 D-8 (OD-W5-14): staff only; not on the OD-HO-001-04 item 6 power-action list
      permission: INCIDENT_OPEN,
      errors: [
        RISK_REQUEST_INVALID,
        INCIDENT_WORK_ORDER_UNKNOWN,
        INCIDENT_REASONS_NOT_APPROVED,
        INCIDENT_REASON_NOT_LISTED,
        INCIDENT_OCCURRED_AT_INVALID,
        RISK_INPUT_SOURCE_UNAVAILABLE,
        RISK_ACTOR_NOT_PERMITTED,
        RISK_WRITE_REJECTED,
      ],
      handle: async (request) => {
        const body = requests.openIncident(request.body);
        // D-7 (ADR-0011 S4, S6, P1): the work order is read from Service Execution's facade on the
        // decision pool; unknown is refused, a failed read fails closed, nothing is written
        let facts: Awaited<ReturnType<IncidentWorkOrderReader>>;
        try {
          facts = await incidentWorkOrder(body.workOrderId);
        } catch (error) {
          throw unavailable('work-order', error);
        }
        if (facts === undefined) throw new AppError(INCIDENT_WORK_ORDER_UNKNOWN);
        if (!isRecord(facts) || facts.workOrderId !== body.workOrderId) {
          throw unavailable('work-order', new Error('the work order answer is malformed'));
        }
        return ok(
          await commands.openIncident(transactionOf(request), {
            workOrderId: facts.workOrderId,
            serviceRequestId: facts.serviceRequestId,
            reasonCode: body.reasonCode,
            occurredAt: body.occurredAt,
            // each handler run is one operation; a replay of the request is the idempotency
            // record's (FIX-API-003), never a second handler run
            operationId: crypto.randomUUID(),
            actor: actingUser(request),
          }),
          201,
        );
      },
    }),
    route({
      method: 'GET',
      path: '/incidents/:incidentId',
      operationId: 'getIncident',
      permission: INCIDENT_READ,
      errors: [RISK_REQUEST_INVALID, INCIDENT_NOT_FOUND],
      // D-9: the read is audited in its own transaction
      handle: async (request) =>
        ok(
          await queries.getIncident({
            incidentId: requests.id(request.params.incidentId, 'incident_id'),
            actor: actingUser(request),
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/incidents',
      operationId: 'listIncidents',
      permission: INCIDENT_READ,
      errors: [RISK_REQUEST_INVALID],
      // D-9: the incidents of one work order; the read is audited with a count
      handle: async (request) =>
        ok(
          await queries.listIncidents({
            workOrderId: requests.incidentQuery(request.query),
            actor: actingUser(request),
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/complaints',
      operationId: 'openComplaint',
      // FIX-RISK-008 D-11 (OD-W6-15 placeholder): staff only; not on the OD-HO-001-04 item 6 list
      permission: COMPLAINT_OPEN,
      errors: [
        RISK_REQUEST_INVALID,
        COMPLAINT_WORK_ORDER_UNKNOWN,
        COMPLAINT_CATEGORIES_NOT_APPROVED,
        COMPLAINT_CATEGORY_NOT_LISTED,
        RISK_INPUT_SOURCE_UNAVAILABLE,
        RISK_ACTOR_NOT_PERMITTED,
        RISK_WRITE_REJECTED,
      ],
      handle: async (request) => {
        const body = requests.openComplaint(request.body);
        // D-10 (ADR-0011 S4, S6, P1): the work order is read from Service Execution's facade on the
        // decision pool; unknown is refused, a failed or mismatched read fails closed, nothing is written
        let facts: Awaited<ReturnType<IncidentWorkOrderReader>>;
        try {
          facts = await incidentWorkOrder(body.workOrderId);
        } catch (error) {
          throw unavailable('work-order', error);
        }
        if (facts === undefined) throw new AppError(COMPLAINT_WORK_ORDER_UNKNOWN);
        if (
          !isRecord(facts) ||
          facts.workOrderId !== body.workOrderId ||
          typeof facts.serviceRequestId !== 'string'
        ) {
          throw unavailable('work-order', new Error('the work order answer is malformed'));
        }
        return ok(
          await commands.openComplaint(transactionOf(request), {
            workOrderId: facts.workOrderId,
            serviceRequestId: facts.serviceRequestId,
            subjectKind: body.subjectKind,
            categoryCode: body.categoryCode,
            // each handler run is one operation; a replay of the request is the idempotency
            // record's (FIX-API-003), never a second handler run
            operationId: crypto.randomUUID(),
            actor: actingUser(request),
          }),
          201,
        );
      },
    }),
    // FIX-RISK-008 D-6, D-8, D-11: one route per step of section 5, version-checked (the body's expected_version, FIX-API-004)
    ...COMPLAINT_STEP_ROUTES.map(([path, operationId]) =>
      route({
        method: 'POST',
        path: `/complaints/:complaintId/${path}`,
        operationId,
        permission: COMPLAINT_ADVANCE,
        versioned: true,
        errors: [
          RISK_REQUEST_INVALID,
          COMPLAINT_NOT_FOUND,
          VERSION_CONFLICT,
          COMPLAINT_TRANSITION_INVALID,
          RISK_ACTOR_NOT_PERMITTED,
          RISK_WRITE_REJECTED,
        ],
        handle: async (request) => {
          const complaintId = requests.id(request.params.complaintId, 'complaint_id');
          requests.complaintStep(request.body);
          return ok(
            await commands[operationId](transactionOf(request), {
              complaintId,
              expectedVersion: expectedVersionOf(request),
              operationId: crypto.randomUUID(),
              actor: actingUser(request),
            }),
          );
        },
      }),
    ),
    route({
      method: 'GET',
      path: '/complaints/:complaintId',
      operationId: 'getComplaint',
      permission: COMPLAINT_READ,
      errors: [RISK_REQUEST_INVALID, COMPLAINT_NOT_FOUND],
      // D-12: the read is audited in its own transaction
      handle: async (request) =>
        ok(
          await queries.getComplaint({
            complaintId: requests.id(request.params.complaintId, 'complaint_id'),
            actor: actingUser(request),
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/complaints',
      operationId: 'listComplaints',
      permission: COMPLAINT_READ,
      errors: [RISK_REQUEST_INVALID],
      // D-12: the complaints of one work order; the read is audited with a count
      handle: async (request) =>
        ok(
          await queries.listComplaints({
            workOrderId: requests.complaintQuery(request.query),
            actor: actingUser(request),
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/fraud-signals',
      operationId: 'getFraudSignals',
      permission: FRAUD_SIGNAL_READ,
      errors: [RISK_REQUEST_INVALID],
      // FIX-RISK-011 D-9: the fraud signals of one work order; the read is audited with a count.
      // Record only (OD-W6-22 option A): no route changes or acts on a signal.
      handle: async (request) =>
        ok(
          await queries.getFraudSignals({
            workOrderId: requests.fraudSignalQuery(request.query),
            actor: actingUser(request),
          }),
        ),
    }),
    // FIX-RISK-009 D-15
    ...claimRoutes(),
    // FIX-RISK-014 D-1
    ...staffRiskRoutes(),
  ];
}
