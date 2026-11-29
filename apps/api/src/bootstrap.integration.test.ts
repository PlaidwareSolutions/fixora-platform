import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { startApi } from './bootstrap.js';
import type { ListeningAddress } from './http/server.js';

/**
 * The API smoke test (FIX-API-001, decision D9): the real bootstrap against the PostgreSQL named by
 * `DATABASE_URL` (the dedicated test database, under the shared marker guard, with the fourteen
 * schemas provisioned so the baseline assertion passes and, since FIX-DEP-007 D4, the bundled
 * migration set applied through the package runner so the migration gate passes) on an ephemeral port; the root route, an
 * unknown route and a credentialed request are probed end to end; the abort signal stops it and
 * everything closes. Fails closed without the variable.
 */
function required(name: 'DATABASE_URL'): string {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    throw new Error(`${name} must be set; the fixora-api smoke test fails closed without it`);
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return raw;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const json = (response: Response): Promise<unknown> => response.json();
/** A loopback http origin, allowed only because APP_ENV is development (FIX-SEC-002 D8). */
const BROWSER_ORIGIN = 'http://localhost:3000';
const source = (version: string): Record<string, string> => ({
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-api',
  SERVICE_VERSION: version,
  DATABASE_URL: required('DATABASE_URL'),
  PORT: '0',
  API_BODY_LIMIT_BYTES: '65536',
  API_REQUEST_TIMEOUT_MS: '5000',
  API_HEALTH_CHECK_TIMEOUT_MS: '2000',
  API_CORS_ALLOWED_ORIGINS: BROWSER_ORIGIN,
});

/** Hides the migration ledger for `body`, so the gate sees no ledger at all, and restores it. */
async function withoutLedger(admin: DatabaseTestAdmin, body: () => Promise<void>): Promise<void> {
  await admin.rows('ALTER TABLE platform.schema_versions RENAME TO schema_versions_gate_probe');
  try {
    await body();
  } finally {
    await admin.rows('ALTER TABLE platform.schema_versions_gate_probe RENAME TO schema_versions');
  }
}

describe('fixora-api bootstrap against the real database', () => {
  const sink = createMemorySink();
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;

  beforeAll(async () => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(required('DATABASE_URL')) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      // FIX-DEP-007 D4: the bundled set through the package runner, so the migration gate passes
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('starts on an ephemeral port, answers the root, an unknown route and a credentialed request, stops on the signal and closes everything', async () => {
    const controller = new AbortController();
    let bound: ListeningAddress | undefined;
    let listening: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      listening = resolve;
    });
    const run = startApi({
      source: source('smoke-1'),
      signal: controller.signal,
      sink,
      onListening: (address) => {
        bound = address;
        listening();
      },
    });
    let base: string | undefined;
    try {
      await Promise.race([ready, run]);
      expect(bound).toBeDefined();
      expect(bound?.port).toBeGreaterThan(0);
      base = `http://127.0.0.1:${String(bound?.port ?? 0)}`;

      const root = await fetch(`${base}/api/v1`, {
        headers: { 'x-correlation-id': 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC' },
      });
      expect(root.status).toBe(200);
      expect(root.headers.get('content-type')).toBe('application/json; charset=utf-8');
      expect(root.headers.get('x-correlation-id')).toBe('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
      expect(root.headers.get('x-request-id')).toMatch(UUID);
      expect(await json(root)).toEqual({
        data: { service_name: 'fixora-api', api_version: 'v1' },
        meta: {
          request_id: root.headers.get('x-request-id'),
          correlation_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        },
      });

      // FIX-SEC-002: the configured origin is answered cross-origin, from the real configuration
      const preflight = await fetch(`${base}/api/v1`, {
        method: 'OPTIONS',
        headers: {
          origin: BROWSER_ORIGIN,
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'authorization',
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(BROWSER_ORIGIN);
      const crossOrigin = await fetch(`${base}/api/v1`, { headers: { origin: BROWSER_ORIGIN } });
      expect(crossOrigin.status).toBe(200);
      expect(crossOrigin.headers.get('access-control-allow-origin')).toBe(BROWSER_ORIGIN);

      const missing = await fetch(`${base}/api/v1/nothing/here`);
      expect(missing.status).toBe(404);
      expect(await json(missing)).toMatchObject({
        error: { code: 'API_ROUTE_NOT_FOUND', retryable: false },
        meta: { request_id: missing.headers.get('x-request-id') },
      });

      const credentialed = await fetch(`${base}/api/v1`, {
        headers: { authorization: 'Bearer smoke-token-that-no-provider-can-verify' },
      });
      expect(credentialed.status).toBe(503);
      expect(await json(credentialed)).toMatchObject({
        error: { code: 'AUTH_PROVIDER_UNAVAILABLE', retryable: true },
      });

      // FIX-ID-002: the identity routes are mounted and, with the unselected provider, refuse an
      // anonymous caller before the Customer & Identity authoriser (FIX-ID-005) is consulted
      const me = await fetch(`${base}/api/v1/me`);
      expect(me.status).toBe(401);
      expect(await json(me)).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });

      // FIX-OBS-001: alive, and ready against the real database and its approved schemas
      expect((await fetch(`${base}/health/live`)).status).toBe(200);
      const readiness = await fetch(`${base}/health/ready`);
      expect(readiness.status).toBe(200);
      expect(await json(readiness)).toMatchObject({
        data: {
          status: 'ready',
          checks: [
            { name: 'database', status: 'pass' },
            { name: 'shutdown', status: 'pass' },
          ],
        },
      });
    } finally {
      controller.abort();
      await run;
    }
    await expect(fetch(`${base}/api/v1`)).rejects.toThrow();

    const messages = sink.records.map((record) => record.message);
    expect(
      sink.records.find((record) => record.message === 'fixora-api started: listening'),
    ).toMatchObject({
      routes: 282, // FIX-SVC-007 adds two (listNeedsPersonRecords, listRefusedCompletions under /manage); FIX-SUP-007 adds four (retireTrade, retireSkill, listTechnicianActivationReview, getCredentialEvidence under /manage); FIX-HO-014 adds two (getTechnicianFindingsAsHomeowner, getInstalledPartsAsHomeowner); FIX-SVC-008 adds one (listTechnicianPropertyEquipment); FIX-RISK-014 adds five (createEligibilityBlock, listEligibilityBlocks, getOverrideHistory, listPolicyVersions, previewPolicy under /manage); FIX-PLAT-009 adds two (listAuditEvents, listJobFailures under /manage); FIX-HOME-009 adds six (warranty and maintenance records); FIX-TECH-014 adds one (getMyCredentialStatus); FIX-TECH-021 adds two (confirmScopeV2, requestScopeChangeV2); FIX-RISK-009 adds eight (openClaim, recordClaimEvidence, submitClaimForReview, decideClaim, startClaimRemediation, closeClaim, getClaim, listClaims under /manage); OD-SVC-003-02 adds two (listEndedAssignmentWorkOrders, closeWorkOrderAfterAssignmentEnded under /manage); FIX-RISK-008 adds eight (openComplaint, the five complaint steps, getComplaint, listComplaints under /manage); FIX-ID-008 adds two (getContactAddresses, setContactAddress); FIX-COM-002 adds ten (six payer and staff payment routes, four under /manage); FIX-CON-009 adds one (getContractorJobReport); FIX-RISK-007 adds three (openIncident, getIncident, listIncidents under /manage); G-TECH-009-1 adds one (listUnconfirmedRejectionPaths under /manage); FIX-TECH-011 adds one (getInstalledPartsAsTechnician); FIX-ENG-002 adds six (three recipient inbox routes, three under /manage); FIX-SVC-005 adds one (listPendingScopeChanges under /manage); FIX-FUL-006 adds two (getBookingOffer, listCaseServiceRequests); FIX-FUL-008 adds one (takeOverServiceRequest under /manage); FIX-FUL-007 adds two (getTechnicianAppointment, listMyAssignments); FIX-SUP-006 adds seven (four staff reference-data and skill routes, the staff availability override, two technician self-availability routes); FIX-SVC-002 adds thirty-one (seventeen technician routes, eight homeowner routes, six under /manage); FIX-TECH-006 adds one (getTechnicianDiagnosticBrief); FIX-CON-005 adds one (listContractorCredentials); FIX-FUL-002 Part B adds seventeen (four homeowner appointment routes, twelve technician routes, assignTechnician under /manage); FIX-FUL-002 Part A adds nine (createServiceRequest, getServiceRequest, cancelServiceRequest and the six dispatch routes under /manage); FIX-CON-011 adds one (changeOrganizationMemberRoles); FIX-CON-007 adds one (getServiceZoneOptions); FIX-CON-002 adds three (updateContractorProfile, getContractorAgreement, acceptContractorAgreement); FIX-CON-003 adds one (listTechnicians); FIX-RISK-012 adds one (the eligibility block override); FIX-SUP-002 adds 34 (the Marketplace Supply routes, eleven of them under /manage); FIX-ID-007 adds six (the organization routes); FIX-HO-021 adds one (the recent sign-in check); FIX-HO-006 adds two (analysis-status, open cases); FIX-DIAG-007 adds two (conclude-with-result, held cases); FIX-HO-005 adds one (the capture requirements); FIX-HO-004 adds two (the intake questions, the pre-capture safety check); FIX-DIAG-005 adds two (route-to-review, close-with-safety-guidance); FIX-DIAG-002 adds thirteen; the root, two health probes, the Customer & Identity, Home Intelligence and the 12 Trust & Risk routes (FIX-RISK-005's 11 and FIX-RISK-006's risk queue)
      auth_provider: 'unselected',
      authorizer: 'customer-identity', // FIX-ID-005 AC-01: the domain authoriser, not deny-all
      log_level: 'info',
      port: bound?.port,
      cors_allowed_origins: 1,
      declared_policies: 18, // FIX-RISK-009 D-3 the claim outcome list; FIX-RISK-008 D-3 the complaint category list; FIX-COM-002 the fee and refund policies; FIX-RISK-007 D-2 the incident reason list; FIX-FUL-006 the booking blocks; FIX-SVC-002 review M4 the completion evidence policy; FIX-DIAG-002 D-8 safety check; FIX-RISK-013 D-2 technician compliance; FIX-FUL-002 matching, scheduling, eligibility freshness; FIX-DIAG-008 deletion veto window; FIX-VS-003 Part 2b the five onboarding step policies
    });
    // the two successful probes are logged at debug, below this logger's info level (D5)
    expect(messages.filter((message) => message === 'api request')).toHaveLength(6);
    expect(messages.at(-1)).toBe('fixora-api stopped');
    const text = JSON.stringify(sink.records);
    expect(text).not.toContain(required('DATABASE_URL'));
    expect(text).not.toContain('smoke-token-that-no-provider-can-verify');
    expect(text).not.toContain(BROWSER_ORIGIN); // the start line counts origins; no line names one
  });

  test('a stop signal during start-up ends the process without listening', async () => {
    const controller = new AbortController();
    const quiet = createMemorySink();
    controller.abort();
    await startApi({
      source: source('smoke-2'),
      signal: controller.signal,
      sink: quiet,
      onListening: () => {
        throw new Error('the server must not listen after the stop signal');
      },
    });
    const messages = quiet.records.map((record) => record.message);
    expect(messages).toContain(
      'fixora-api stopped before listening: the stop signal arrived during start-up',
    );
    expect(messages).not.toContain('fixora-api stopped');
    expect(messages).not.toContain('fixora-api started: listening');
  });

  test('violation (FIX-DEP-007 D4): with no ledger the gate, with no wait, refuses the start with DATABASE_MIGRATION_PENDING before listening', async () => {
    if (admin === undefined) throw new Error('the suite did not start');
    const controller = new AbortController();
    const memory = createMemorySink();
    await withoutLedger(admin, async () => {
      const error = await startApi({
        source: source('smoke-3'),
        signal: controller.signal,
        sink: memory,
        onListening: () => {
          throw new Error('the server must not listen while a migration is pending');
        },
      }).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'DATABASE_MIGRATION_PENDING' });
    });
    const messages = memory.records.map((r) => r.message);
    expect(messages).not.toContain('fixora-api started: listening');
    expect(memory.records.find((r) => r.message === 'fixora-api failed to start')).toMatchObject({
      error_code: 'DATABASE_MIGRATION_PENDING',
      service_name: 'fixora-api',
    });
  });
});
