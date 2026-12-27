import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { IDENTITY_ERRORS } from '@fixora/domain-customer-identity/application';
import {
  ECOSYSTEM_ERRORS,
  ECOSYSTEM_RULE_ERRORS,
  INTEGRATION_APPLICATION_ERRORS,
} from '@fixora/domain-ecosystem/application';
import {
  DIAGNOSIS_AI_ROLLOUT_ERRORS,
  DIAGNOSIS_APPLICATION_ERRORS,
  DIAGNOSIS_ERRORS,
  DIAGNOSIS_LABEL_ERRORS,
  DIAGNOSIS_SAFETY_ERRORS,
  DIAGNOSIS_TRANSITION_ERRORS,
} from '@fixora/domain-diagnosis-ai/application';
import {
  ENGAGEMENT_APPLICATION_ERRORS,
  ENGAGEMENT_ERRORS,
  ENGAGEMENT_RULE_ERRORS,
} from '@fixora/domain-engagement/application';
import { HOME_ERRORS } from '@fixora/domain-home-intelligence/application';
import {
  INTELLIGENCE_APPLICATION_ERRORS,
  INTELLIGENCE_ERRORS,
  INTELLIGENCE_RULE_ERRORS,
} from '@fixora/domain-intelligence/application';
import {
  GROWTH_APPLICATION_ERRORS,
  GROWTH_ERRORS,
  GROWTH_RULE_ERRORS,
} from '@fixora/domain-growth/application';
import {
  OPERATIONS_APPLICATION_ERRORS,
  OPERATIONS_ERRORS,
  OPERATIONS_RULE_ERRORS,
} from '@fixora/domain-operations/application';
import {
  COMMERCE_APPLICATION_ERRORS,
  COMMERCE_ERRORS,
  COMMERCE_RULE_ERRORS,
} from '@fixora/domain-commerce/application';
import {
  SUPPLY_APPLICATION_ERRORS,
  SUPPLY_ERRORS,
  SUPPLY_TRANSITION_ERRORS,
} from '@fixora/domain-marketplace-supply/application';
import { RISK_ERRORS } from '@fixora/domain-trust-risk/application';
import {
  SERVICE_APPLICATION_ERRORS,
  SERVICE_ERRORS,
  SERVICE_RULE_ERRORS,
} from '@fixora/domain-service-execution/application';
import { CONTRACT_GRAMMAR, PATH_PREFIXES, loadApiContract } from '@fixora/platform-api-contract';
import { AUTHORIZATION_ERRORS, AUTH_ERRORS } from '@fixora/platform-auth';
import {
  FULFILLMENT_APPLICATION_ERRORS,
  FULFILLMENT_ERRORS,
  FULFILLMENT_RULE_ERRORS,
} from '@fixora/domain-marketplace-fulfillment/application';
import { CONCURRENCY_ERRORS, DATABASE_ERRORS, TRANSACTION_ERRORS } from '@fixora/platform-database';
import {
  type ErrorDefinition,
  INTERNAL_UNEXPECTED,
  createErrorCatalog,
} from '@fixora/platform-errors';
import { FEATURE_FLAG_ERRORS } from '@fixora/platform-feature-flags/store';
import { IDEMPOTENCY_ERRORS, IDEMPOTENCY_KEY_HEADER } from '@fixora/platform-idempotency';
import { EVENT_REDELIVERY_ERRORS, EVENT_RESTART_ERRORS } from '@fixora/platform-outbox';
import { POLICY_ERRORS } from '@fixora/platform-policy';
import { SECURITY_ERRORS } from '@fixora/platform-security';
import { isRecord } from '@fixora/shared-types';
import { pinMessage, pinnedNames, readPins, sortedNames } from '@fixora/test-utils/pins';
import { describe, expect, test } from 'vitest';

import { API_ERRORS } from './http/errors.js';
import { routeErrorCodes } from './http/route-errors.js';
import { API_PREFIX, ROUTE_GRAMMAR, UNVERSIONED_PREFIXES } from './http/router.js';
import { homeRoutes } from './routes/home.js';
import { apiRoutes } from './routes/index.js';
import { AUDIT_REVEAL_ERRORS, PLATFORM_RECORD_ERRORS } from './routes/platform-records.js';
import {
  STUB_LABEL_READING,
  stubApiDomains,
  stubApiDomainsWithStreams,
} from './test-support/domains.js';

/**
 * The gate that keeps the running API and the published contract equal (FIX-API-002, decision D7):
 * every route the bootstrap composes is an operation of `contracts/api/openapi.yaml` with the same
 * method, path and operation id, authenticated exactly when the operation names the bearer scheme, idempotent exactly when it requires the `Idempotency-Key` header,
 * and nothing is declared on one side only. The document's own validity and its comparison with
 * the last accepted contract are the platform package's contract suite.
 */
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const compare = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);
const identity = {
  service_name: 'fixora-api',
  service_version: 'contract',
  environment: 'development',
} as const;

const HEALTH = { checks: [], checkTimeoutMs: 100, draining: () => false };
const ROUTES = apiRoutes(identity, HEALTH, stubApiDomainsWithStreams(STUB_LABEL_READING));
const pin = (name: string) => new URL(`./pins/${name}.txt`, import.meta.url);
const UPDATE_PINS =
  'cd apps/api && FIXORA_UPDATE_PINS=1 ./node_modules/.bin/vitest run src/api.contract.test.ts src/staff-routes.test.ts';

/**
 * The error catalog the API publishes (FIX-ID-002 D13): every definition a route of this process can
 * answer, composed with `createErrorCatalog` from the platform packages, the API's own and the
 * Customer & Identity, Home Intelligence and Trust & Risk domains', so a duplicate code across them fails here.
 */
const CATALOG = createErrorCatalog([
  INTERNAL_UNEXPECTED,
  ...AUTH_ERRORS,
  ...AUTHORIZATION_ERRORS,
  ...DATABASE_ERRORS,
  ...TRANSACTION_ERRORS,
  ...CONCURRENCY_ERRORS,
  ...IDEMPOTENCY_ERRORS,
  ...SECURITY_ERRORS,
  ...API_ERRORS,
  ...(IDENTITY_ERRORS as readonly ErrorDefinition[]),
  ...(HOME_ERRORS as readonly ErrorDefinition[]),
  ...(RISK_ERRORS as readonly ErrorDefinition[]),
  ...DIAGNOSIS_ERRORS,
  ...DIAGNOSIS_LABEL_ERRORS,
  ...DIAGNOSIS_TRANSITION_ERRORS,
  ...DIAGNOSIS_SAFETY_ERRORS,
  ...DIAGNOSIS_APPLICATION_ERRORS,
  ...DIAGNOSIS_AI_ROLLOUT_ERRORS,
  ...SUPPLY_ERRORS,
  ...SUPPLY_TRANSITION_ERRORS,
  ...SUPPLY_APPLICATION_ERRORS,
  ...FULFILLMENT_ERRORS,
  ...FULFILLMENT_RULE_ERRORS,
  ...FULFILLMENT_APPLICATION_ERRORS,
  ...SERVICE_ERRORS,
  ...SERVICE_RULE_ERRORS,
  ...SERVICE_APPLICATION_ERRORS,
  ...ENGAGEMENT_ERRORS,
  ...ENGAGEMENT_RULE_ERRORS,
  ...ENGAGEMENT_APPLICATION_ERRORS,
  ...COMMERCE_ERRORS,
  ...COMMERCE_RULE_ERRORS,
  ...COMMERCE_APPLICATION_ERRORS,
  // FIX-RISK-014 D-8: the preview route answers the platform policy engine's refusals
  ...POLICY_ERRORS,
  // FIX-PLAT-009: the staff reads of platform records
  ...PLATFORM_RECORD_ERRORS,
  // FIX-MGMT-013 D-4: the per-row reveal of an audit row
  ...AUDIT_REVEAL_ERRORS,
  // FIX-PLAT-010: the feature flag administration
  ...FEATURE_FLAG_ERRORS,
  // G-PLAT-EVT-REDELIVER-1: the operator's event redelivery (the outbox package owns the codes)
  ...EVENT_REDELIVERY_ERRORS,
  // G-PROD-006-2: the restart of a parked event
  ...EVENT_RESTART_ERRORS,
  // FIX-OPS-002 Part 1: the Operations case and queue routes
  ...OPERATIONS_ERRORS,
  ...OPERATIONS_APPLICATION_ERRORS,
  // FIX-OPS-003: the refusals of the Operations machines
  ...OPERATIONS_RULE_ERRORS,
  // FIX-INT-002: the Intelligence staff routes and the refusals of its machines
  ...INTELLIGENCE_ERRORS,
  ...INTELLIGENCE_APPLICATION_ERRORS,
  ...INTELLIGENCE_RULE_ERRORS,
  // FIX-GROW-002: the Growth campaign, segment and status routes
  ...GROWTH_ERRORS,
  ...GROWTH_APPLICATION_ERRORS,
  ...GROWTH_RULE_ERRORS,
  // FIX-ECO-002: the Ecosystem staff routes
  ...ECOSYSTEM_ERRORS,
  ...ECOSYSTEM_RULE_ERRORS,
  ...INTEGRATION_APPLICATION_ERRORS,
]);

/** The statuses an operation declares, `$ref` responses included. */
function declaredStatuses(document: unknown, method: string, path: string): string[] {
  if (!isRecord(document) || !isRecord(document.paths)) return [];
  const item = document.paths[path];
  const operation = isRecord(item) ? item[method.toLowerCase()] : undefined;
  return isRecord(operation) && isRecord(operation.responses)
    ? Object.keys(operation.responses)
    : [];
}

describe('the API and its OpenAPI contract', () => {
  // read once: the contract is large, and each test reads the same file (a per-test read timed out
  // under a loaded CI runner)
  const contract = loadApiContract({ repositoryRoot, baseline: false });

  test('FIX-DIAG-013: both label routes declare the limit of their paid call, so the deadline is checked at start', () => {
    const limits = ROUTES.filter((route) => route.operationId.startsWith('readEquipmentLabel')).map(
      (route) => route.outsideCallTimeoutMs,
    );
    expect(limits).toEqual([STUB_LABEL_READING.timeoutMs, STUB_LABEL_READING.timeoutMs]);
  });

  test('declare the same operations, with the same authentication', () => {
    const declared = ROUTES.map((route) => ({
      operationId: route.operationId,
      method: route.method,
      path: route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}'),
      authenticated: route.auth === 'authenticated',
      // FIX-DIAG-013: an `exclusive` route requires the key too; its description says nothing replays
      idempotent: route.idempotency !== 'none',
      versioned: route.concurrency === 'expected-version',
      stream: route.stream !== undefined,
    })).sort((a, b) => (a.path === b.path ? compare(a.method, b.method) : compare(a.path, b.path)));
    const published = contract.operations.map((operation) => ({
      operationId: operation.operationId,
      method: operation.method,
      path: operation.path,
      authenticated: operation.security.includes('bearerAuth'),
      idempotent: operation.idempotent,
      versioned: operation.versioned,
      stream: operation.stream,
    }));
    expect(declared).toEqual(published);
    // a provider webhook is exactly a signature route, and only one lives under /webhooks (FIX-API-005)
    for (const route of ROUTES)
      expect(route.auth === 'signature', route.operationId).toBe(
        route.path.startsWith('/webhooks/'),
      );
    expect(declared.length).toBeGreaterThan(0);
    expect(new Set(declared.map((route) => route.operationId)).size).toBe(declared.length);
    // Every route by name (src/pins/routes.txt): a route cannot appear or disappear unnoticed.
    const names = ROUTES.map((route) => route.operationId);
    expect(sortedNames(names), pinMessage(pin('routes'), names, UPDATE_PINS)).toEqual(
      pinnedNames(pin('routes'), names),
    );
  });

  test('each operation publishes exactly the codes its route can answer, each in the composed catalog and answered with a declared status (FIX-ID-002 D13)', () => {
    const byId = new Map(
      contract.operations.map((operation) => [operation.operationId, operation]),
    );
    let published = 0;
    const unpublished: string[] = [];
    const anonymousPublished: string[] = [];
    for (const route of ROUTES) {
      const operation = byId.get(route.operationId);
      expect(operation, route.operationId).toBeDefined();
      if (operation === undefined) continue;
      // every authorised route publishes its catalog; the anonymous probes and root may omit it
      if (route.access === undefined && operation.errorCodes.length === 0) {
        unpublished.push(route.operationId);
        continue;
      }
      if (route.access === undefined) anonymousPublished.push(route.operationId);
      published += 1;
      const codes = routeErrorCodes(route);
      expect(operation.errorCodes, route.operationId).toEqual(codes);
      const statuses = declaredStatuses(
        contract.document,
        route.method,
        route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}'),
      );
      for (const code of codes) {
        const definition = CATALOG.get(code);
        expect(definition, `${route.operationId} ${code} is in the catalog`).toBeDefined();
        expect(statuses, `${route.operationId} declares the status of ${code}`).toContain(
          String(definition?.status),
        );
      }
      // and no error status is declared that no published code answers
      const answered = new Set(codes.map((code) => String(CATALOG.get(code)?.status)));
      for (const status of statuses.filter((value) => Number(value) >= 400)) {
        expect(answered.has(status), `${route.operationId} ${status} is answered`).toBe(true);
      }
    }
    // An anonymous route that can refuse publishes its catalog like an authorised one. Each is named
    // here, so a new anonymous route that answers errors is a decision someone made (FIX-ENG-007
    // D-10: the unsubscribe link, whose signed token is the whole authority).
    expect(anonymousPublished.sort()).toEqual([
      'unsubscribeFromMarketing',
      'unsubscribeFromMarketingOneClick',
    ]);
    expect(published).toBe(
      ROUTES.filter((route) => route.access !== undefined).length + anonymousPublished.length,
    );
    // Which routes exist and which are unpublished are pinned by name, one per line (src/pins/,
    // docs/implementation/derived-count-pins-plan.md); the published total is derived from them.
    expect(
      sortedNames(unpublished),
      pinMessage(pin('unpublished-operations'), unpublished, UPDATE_PINS),
    ).toEqual(pinnedNames(pin('unpublished-operations'), unpublished));
    expect(published).toBe(
      readPins(pin('routes')).length - readPins(pin('unpublished-operations')).length,
    );
  });

  test('every Trust & Risk operation declares 401 and 403, and 404 when its request can name a missing resource (FIX-RISK-005 AC; reading R-2)', () => {
    const risk = ROUTES.filter((route) => route.access?.permission.owner === 'trust-risk');
    // FIX-RISK-007: +3 (openIncident, getIncident, listIncidents)
    // FIX-RISK-008: +8 (openComplaint, five steps, getComplaint, listComplaints)
    // FIX-RISK-009: +8 (the claim routes)
    // FIX-RISK-014: +5 (the block create and read, the override history, the version list, the preview)
    // FIX-RISK-009 withdrawal Part B: +1 (withdrawClaim)
    // FIX-RISK-011: +1 (getFraudSignals)
    expect(risk).toHaveLength(39);
    for (const route of risk) {
      const path = route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
      const statuses = declaredStatuses(contract.document, route.method, path);
      expect(statuses, route.operationId).toContain('401');
      expect(statuses, route.operationId).toContain('403');
      expect(statuses.includes('404'), route.operationId).toBe(path.includes('{'));
    }
  });

  test('the router and the contract pipeline share one grammar for paths and operation ids', () => {
    expect(ROUTE_GRAMMAR.literalSegment.source).toBe(CONTRACT_GRAMMAR.literalSegment.source);
    expect(ROUTE_GRAMMAR.parameterName.source).toBe(CONTRACT_GRAMMAR.parameterName.source);
    expect(ROUTE_GRAMMAR.operationId.source).toBe(CONTRACT_GRAMMAR.operationId.source);
    expect([API_PREFIX, ...UNVERSIONED_PREFIXES]).toEqual([...PATH_PREFIXES]);
    expect(IDEMPOTENCY_KEY_HEADER).toBe('idempotency-key'); // the header name the contract rule recognises
  });
});

/**
 * FIX-HOME-005 D12, AC-11: every negative response of the Home Intelligence matrix is published. Each
 * of the 27 Home operations declares 401, 403 and 503 with `AUTH_REQUIRED`, `AUTH_FORBIDDEN` and
 * `AUTH_AUTHORIZER_UNAVAILABLE`; each property route 404 `HOME_PROPERTY_NOT_FOUND`; each property
 * command 409 `VERSION_CONFLICT` and `HOME_PROPERTY_ARCHIVED`; `leaveWaitlist` 404
 * `HOME_WAITLIST_ENTRY_NOT_FOUND`; `joinWaitlist` 422 `HOME_WAITLIST_CONSENT_REQUIRED` and 503
 * `HOME_WAITLIST_CONSENT_UNAVAILABLE`.
 */
describe('the Home Intelligence negative responses in the contract', () => {
  const HOME = homeRoutes(stubApiDomains().homeIntelligence);
  const contract = loadApiContract({ repositoryRoot, baseline: false });
  const byId = new Map(contract.operations.map((operation) => [operation.operationId, operation]));
  const expectPublished = (
    operationId: string,
    path: string,
    method: string,
    pairs: readonly (readonly [string, string])[],
  ): void => {
    const operation = byId.get(operationId);
    expect(operation, operationId).toBeDefined();
    const statuses = declaredStatuses(contract.document, method, path);
    for (const [status, code] of pairs) {
      expect(operation?.errorCodes, `${operationId} ${code}`).toContain(code);
      expect(statuses, `${operationId} ${status}`).toContain(status);
    }
  };

  test('every Home operation publishes the authorization failures; property routes the hidden 404; commands the 409s; the waitlist its own', () => {
    // FIX-HOME-009 adds six (plan D-14); FIX-HO-015 adds the history read (plan D-2)
    expect(HOME).toHaveLength(34);
    for (const route of HOME) {
      const path = route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
      expectPublished(route.operationId, path, route.method, [
        ['401', 'AUTH_REQUIRED'],
        ['403', 'AUTH_FORBIDDEN'],
        ['503', 'AUTH_AUTHORIZER_UNAVAILABLE'],
      ]);
      if (route.path.includes(':propertyId')) {
        expectPublished(route.operationId, path, route.method, [
          ['404', 'HOME_PROPERTY_NOT_FOUND'],
        ]);
        if (route.method === 'POST') {
          expectPublished(route.operationId, path, route.method, [
            ['409', 'HOME_PROPERTY_ARCHIVED'],
          ]);
          // FIX-HOME-009 D-1: the record commands carry no expected version
          if (route.concurrency === 'expected-version') {
            expectPublished(route.operationId, path, route.method, [['409', 'VERSION_CONFLICT']]);
          }
        }
      }
    }
    // FIX-HO-015: the history read is the twentieth property route
    expect(HOME.filter((route) => route.path.includes(':propertyId'))).toHaveLength(20);
    // FIX-HOME-009 D-5: a correction publishes its predecessor's refusals
    for (const [operationId, path] of [
      ['correctWarranty', '/api/v1/properties/{propertyId}/warranties/{warrantyId}/correction'],
      [
        'correctMaintenanceRecord',
        '/api/v1/properties/{propertyId}/maintenance-records/{maintenanceRecordId}/correction',
      ],
    ] as const) {
      expectPublished(operationId, path, 'POST', [
        ['404', 'HOME_RECORD_NOT_FOUND'],
        ['409', 'HOME_RECORD_SUPERSEDED'],
      ]);
    }
    expectPublished('leaveWaitlist', '/api/v1/waitlist-entries/{entryId}/leave', 'POST', [
      ['404', 'HOME_WAITLIST_ENTRY_NOT_FOUND'],
    ]);
    expectPublished('joinWaitlist', '/api/v1/waitlist-entries', 'POST', [
      ['422', 'HOME_WAITLIST_CONSENT_REQUIRED'],
      ['503', 'HOME_WAITLIST_CONSENT_UNAVAILABLE'],
    ]);
  });
});

/**
 * FIX-DIAG-005 AC-01 (contract half): every negative response of the Diagnosis authorization matrix
 * is published. Each Diagnosis operation (30 with the eight FIX-DIAG-011 version and rollout
 * operations) declares 401 `AUTH_REQUIRED`, 403
 * `AUTH_FORBIDDEN` and 503 `AUTH_AUTHORIZER_UNAVAILABLE`; each case route (a path with a case id) the
 * 404 `DIAGNOSIS_CASE_NOT_FOUND`; each review route the 404 `DIAGNOSIS_REVIEW_NOT_FOUND`; each
 * versioned command the 409 `VERSION_CONFLICT`; and each mutation the 400 of a malformed request.
 */
describe('the Diagnosis negative responses in the contract (FIX-DIAG-005)', () => {
  const DIAGNOSIS = ROUTES.filter((route) => route.access?.permission.owner === 'diagnosis-ai');
  const contract = loadApiContract({ repositoryRoot, baseline: false });
  const byId = new Map(contract.operations.map((operation) => [operation.operationId, operation]));

  test('every Diagnosis operation publishes the authorization failures, the hidden 404s, the version conflict and the bad request', () => {
    expect(DIAGNOSIS).toHaveLength(32);
    for (const route of DIAGNOSIS) {
      const path = route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
      const operation = byId.get(route.operationId);
      expect(operation, route.operationId).toBeDefined();
      const statuses = declaredStatuses(contract.document, route.method, path);
      const expectPair = (status: string, code: string): void => {
        expect(operation?.errorCodes, `${route.operationId} ${code}`).toContain(code);
        expect(statuses, `${route.operationId} ${status}`).toContain(status);
      };
      expectPair('401', 'AUTH_REQUIRED');
      expectPair('403', 'AUTH_FORBIDDEN');
      expectPair('503', 'AUTH_AUTHORIZER_UNAVAILABLE');
      if (path.includes('{diagnosticId}')) expectPair('404', 'DIAGNOSIS_CASE_NOT_FOUND');
      if (path.includes('{reviewId}')) expectPair('404', 'DIAGNOSIS_REVIEW_NOT_FOUND');
      if (route.concurrency === 'expected-version') expectPair('409', 'VERSION_CONFLICT');
      if (route.method === 'POST') expectPair('400', 'DIAGNOSIS_REQUEST_INVALID');
    }
  });

  test('the safety operations publish their own refusals', () => {
    const pairs: readonly (readonly [string, string, string])[] = [
      ['completeHumanReview', '422', 'DIAGNOSIS_CASE_HELD'],
      ['completeHumanReview', '422', 'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE'],
      ['closeWithSafetyGuidance', '403', 'DIAGNOSIS_ACTOR_NOT_PERMITTED'],
      ['closeWithSafetyGuidance', '422', 'DIAGNOSIS_NOT_SAFETY_CASE'],
      ['closeWithSafetyGuidance', '422', 'DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED'],
      ['routeHeldCaseToReview', '409', 'DIAGNOSIS_CASE_NOT_HELD'],
      // FIX-DIAG-007 (amendment A-20): the reviewer-written result for a case held for a person
      ['concludeHeldCaseWithResult', '403', 'DIAGNOSIS_ACTOR_NOT_PERMITTED'],
      ['concludeHeldCaseWithResult', '422', 'DIAGNOSIS_CASE_HELD'],
      ['concludeHeldCaseWithResult', '422', 'DIAGNOSIS_NOT_HELD_FOR_PERSON'],
      ['concludeHeldCaseWithResult', '422', 'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE'],
      ['concludeHeldCaseWithResult', '422', 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'],
      ['concludeHeldCaseWithResult', '422', 'DIAGNOSIS_DIY_OUTCOME_REFUSED'],
      ['concludeHeldCaseWithResult', '422', 'DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED'],
      ['concludeHeldCaseWithResult', '422', 'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED'],
      ['concludeHeldCaseWithResult', '422', 'DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT'],
    ];
    for (const [operationId, status, code] of pairs) {
      const route = DIAGNOSIS.find((r) => r.operationId === operationId);
      expect(route, operationId).toBeDefined();
      const path = (route?.path ?? '').replace(/:([A-Za-z0-9_]+)/g, '{$1}');
      expect(byId.get(operationId)?.errorCodes, `${operationId} ${code}`).toContain(code);
      expect(declaredStatuses(contract.document, route?.method ?? '', path)).toContain(status);
    }
  });

  // FIX-DIAG-011 (founder round 27, OD-W9-17): the governance refusals of the version and rollout
  // operations, and the recent sign-in of each power action (plan D-15)
  test('the AI version and rollout operations publish their governance refusals', () => {
    const pairs: readonly (readonly [string, string, string])[] = [
      ['registerModelVersion', '422', 'DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT'],
      ['registerModelVersion', '409', 'DIAGNOSIS_VERSION_RECORD_CONFLICT'],
      ['registerPromptVersion', '409', 'DIAGNOSIS_VERSION_RECORD_CONFLICT'],
      ['registerRuleVersion', '409', 'DIAGNOSIS_VERSION_RECORD_CONFLICT'],
      ['proposeAiRollout', '422', 'DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT'],
      ['proposeAiRollout', '409', 'DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED'],
      ['proposeAiRollout', '409', 'DIAGNOSIS_AI_ROLLOUT_STALE'],
      ['proposeAiRollout', '409', 'DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED'],
      ['proposeAiRollout', '422', 'DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID'],
      ['approveAiRollout', '409', 'DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED'],
      ['approveAiRollout', '409', 'DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE'],
      ['approveAiRollout', '409', 'DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE'],
      ['approveAiRollout', '409', 'DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED'],
      ['approveAiRollout', '409', 'DIAGNOSIS_AI_ROLLOUT_STALE'],
      ['approveAiRollout', '404', 'DIAGNOSIS_AI_ROLLOUT_NOT_FOUND'],
      ['declineAiRollout', '409', 'DIAGNOSIS_AI_ROLLOUT_DECIDED'],
      ['approveAiRollout', '401', 'AUTH_RECENT_SIGN_IN_REQUIRED'],
      ['proposeAiRollout', '401', 'AUTH_RECENT_SIGN_IN_REQUIRED'],
      ['registerRuleVersion', '401', 'AUTH_RECENT_SIGN_IN_REQUIRED'],
    ];
    for (const [operationId, status, code] of pairs) {
      const route = DIAGNOSIS.find((r) => r.operationId === operationId);
      expect(route, operationId).toBeDefined();
      const path = (route?.path ?? '').replace(/:([A-Za-z0-9_]+)/g, '{$1}');
      expect(byId.get(operationId)?.errorCodes, `${operationId} ${code}`).toContain(code);
      expect(declaredStatuses(contract.document, route?.method ?? '', path)).toContain(status);
    }
    // a decline activates nothing: it is not a power action
    expect(byId.get('declineAiRollout')?.errorCodes).not.toContain('AUTH_RECENT_SIGN_IN_REQUIRED');
  });
});

describe('the time zone on the technician reads (G-TECH-020-3)', () => {
  const contract = loadApiContract({ repositoryRoot, baseline: false });

  test('both schemas declare it additively: a nullable zone, a list of zones, neither required', () => {
    const { schemas } = (
      contract.document as {
        components: {
          schemas: Record<
            string,
            { required: string[]; properties: Record<string, Record<string, unknown>> }
          >;
        };
      }
    ).components;
    const zone = expect.objectContaining({ type: ['string', 'null'], maxLength: 64 }) as unknown;
    const availability = schemas.TechnicianAvailabilityResponse;
    expect(availability?.properties.time_zone).toEqual(zone);
    expect(availability?.properties.service_area_time_zones).toEqual(
      expect.objectContaining({ type: 'array', items: { type: 'string', maxLength: 64 } }),
    );
    expect(availability?.required).toEqual(['technician_id', 'version', 'windows']);
    const appointment = schemas.TechnicianAppointmentResponse;
    expect(appointment?.properties.time_zone).toEqual(zone);
    expect(appointment?.required).not.toContain('time_zone');
  });
});
