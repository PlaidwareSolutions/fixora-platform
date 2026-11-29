import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { IDENTITY_ERRORS } from '@fixora/domain-customer-identity/application';
import {
  DIAGNOSIS_APPLICATION_ERRORS,
  DIAGNOSIS_ERRORS,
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
import { IDEMPOTENCY_ERRORS, IDEMPOTENCY_KEY_HEADER } from '@fixora/platform-idempotency';
import { POLICY_ERRORS } from '@fixora/platform-policy';
import { SECURITY_ERRORS } from '@fixora/platform-security';
import { isRecord } from '@fixora/shared-types';
import { describe, expect, test } from 'vitest';

import { API_ERRORS } from './http/errors.js';
import { routeErrorCodes } from './http/route-errors.js';
import { API_PREFIX, ROUTE_GRAMMAR, UNVERSIONED_PREFIXES } from './http/router.js';
import { homeRoutes } from './routes/home.js';
import { apiRoutes } from './routes/index.js';
import { PLATFORM_RECORD_ERRORS } from './routes/platform-records.js';
import { stubApiDomains } from './test-support/domains.js';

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
const ROUTES = apiRoutes(identity, HEALTH, stubApiDomains());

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
  ...DIAGNOSIS_TRANSITION_ERRORS,
  ...DIAGNOSIS_SAFETY_ERRORS,
  ...DIAGNOSIS_APPLICATION_ERRORS,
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
  test('declare the same operations, with the same authentication', () => {
    const contract = loadApiContract({ repositoryRoot, baseline: false });
    const declared = ROUTES.map((route) => ({
      operationId: route.operationId,
      method: route.method,
      path: route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}'),
      authenticated: route.auth === 'authenticated',
      idempotent: route.idempotency === 'required',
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
  });

  test('each operation publishes exactly the codes its route can answer, each in the composed catalog and answered with a declared status (FIX-ID-002 D13)', () => {
    const contract = loadApiContract({ repositoryRoot, baseline: false });
    const byId = new Map(
      contract.operations.map((operation) => [operation.operationId, operation]),
    );
    let published = 0;
    for (const route of ROUTES) {
      const operation = byId.get(route.operationId);
      expect(operation, route.operationId).toBeDefined();
      if (operation === undefined) continue;
      // every authorised route publishes its catalog; the anonymous probes and root may omit it
      if (route.access === undefined && operation.errorCodes.length === 0) continue;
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
    expect(published).toBe(ROUTES.filter((route) => route.access !== undefined).length);
    // FIX-SUP-006: +7 (createTrade, createSkill, listTradesWithSkills, reviseTechnicianSkills,
    // getMyAvailability, setMyAvailability, overrideTechnicianAvailability) on FIX-SVC-002's 199
    // FIX-FUL-007: +2 (getTechnicianAppointment, listMyAssignments)
    // FIX-FUL-008: +1 (takeOverServiceRequest)
    // FIX-FUL-006: +2 (getBookingOffer, listCaseServiceRequests)
    // FIX-SVC-005: +1 (listPendingScopeChanges)
    // FIX-ENG-002: +6 (listNotifications, getUnreadNotificationCount, markNotificationRead,
    // createMessageTemplateVersion, createSuppression, getNotificationDeliveryStatus)
    // FIX-TECH-011: +1 (getInstalledPartsAsTechnician)
    // G-TECH-009-1: +1 (listUnconfirmedRejectionPaths)
    // FIX-RISK-007: +3 (openIncident, getIncident, listIncidents)
    // FIX-CON-009: +1 (getContractorJobReport)
    // FIX-COM-002 Part 1: +10 (createPayment, getPaymentStatus, getPayment, getRefund,
    // authorizePayment, adjustAuthorization, capturePayment, refundPayment, reconcilePayment,
    // getPaymentAsStaff)
    // FIX-ID-008: +2 (getContactAddresses, setContactAddress)
    // FIX-RISK-008: +8 (openComplaint, five steps, getComplaint, listComplaints)
    // OD-SVC-003-02: +2 (listEndedAssignmentWorkOrders, closeWorkOrderAfterAssignmentEnded)
    // FIX-RISK-009: +8 (the six claim commands, getClaim, listClaims)
    // FIX-TECH-021 D-2: +2 (confirmScopeV2, requestScopeChangeV2)
    // FIX-TECH-014: +1 (getMyCredentialStatus)
    // FIX-HOME-009: +6 (listWarranties, recordWarranty, correctWarranty, listMaintenanceRecords,
    // recordMaintenanceCompletion, correctMaintenanceRecord)
    // FIX-PLAT-009: +2 (listAuditEvents, listJobFailures)
    // FIX-RISK-014: +5 (createEligibilityBlock, getEligibilityBlocks, getOverrideHistory,
    // listPolicyVersions, previewPolicy)
    // FIX-SVC-008: +1 (listTechnicianPropertyEquipment)
    // FIX-HO-014 D-2: +2 (getTechnicianFindingsAsHomeowner, getInstalledPartsAsHomeowner)
    // FIX-SUP-007: +4 (retireTrade, retireSkill, listTechnicianActivationReview, getCredentialEvidence)
    // FIX-SVC-007: +2 (listNeedsPersonRecords, listRefusedCompletions)
    expect(published).toBe(279);
  });

  test('every Trust & Risk operation declares 401 and 403, and 404 when its request can name a missing resource (FIX-RISK-005 AC; reading R-2)', () => {
    const contract = loadApiContract({ repositoryRoot, baseline: false });
    const risk = ROUTES.filter((route) => route.access?.permission.owner === 'trust-risk');
    // FIX-RISK-007: +3 (openIncident, getIncident, listIncidents)
    // FIX-RISK-008: +8 (openComplaint, five steps, getComplaint, listComplaints)
    // FIX-RISK-009: +8 (the claim routes)
    // FIX-RISK-014: +5 (the block create and read, the override history, the version list, the preview)
    expect(risk).toHaveLength(37);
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
    // FIX-HOME-009 adds six (plan D-14)
    expect(HOME).toHaveLength(33);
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
    expect(HOME.filter((route) => route.path.includes(':propertyId'))).toHaveLength(19);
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
 * is published. Each of the 19 Diagnosis operations declares 401 `AUTH_REQUIRED`, 403
 * `AUTH_FORBIDDEN` and 503 `AUTH_AUTHORIZER_UNAVAILABLE`; each case route (a path with a case id) the
 * 404 `DIAGNOSIS_CASE_NOT_FOUND`; each review route the 404 `DIAGNOSIS_REVIEW_NOT_FOUND`; each
 * versioned command the 409 `VERSION_CONFLICT`; and each mutation the 400 of a malformed request.
 */
describe('the Diagnosis negative responses in the contract (FIX-DIAG-005)', () => {
  const DIAGNOSIS = ROUTES.filter((route) => route.access?.permission.owner === 'diagnosis-ai');
  const contract = loadApiContract({ repositoryRoot, baseline: false });
  const byId = new Map(contract.operations.map((operation) => [operation.operationId, operation]));

  test('every Diagnosis operation publishes the authorization failures, the hidden 404s, the version conflict and the bad request', () => {
    expect(DIAGNOSIS).toHaveLength(22);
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
});
