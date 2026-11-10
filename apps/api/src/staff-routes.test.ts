import { STAFF_WITHHELD_PERMISSION_KEYS } from '@fixora/domain-customer-identity';
import type { Database } from '@fixora/platform-database';
import { DENY_ALL_AUTHORIZER, RECENT_AUTHENTICATION_WINDOW_MS } from '@fixora/platform-auth';
import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createRouter, defineRoute } from './http/router.js';
import { type ApiServer, createApiServer } from './http/server.js';
import { STAFF_SESSION_RULES } from './http/staff-access.js';
import { apiRoutes } from './routes/index.js';
import { createStubActorResolver } from './test-support/access.js';
import { stubApiDomains } from './test-support/domains.js';

/**
 * The guard against forgetting (FIX-SEC-004 Part 1 step 4, AC-01) and the refusals on every staff
 * route (AC-02, AC-03), with the homeowner regression (AC-06), over every route the API composes.
 *
 * A staff route is a route under `/api/v1/manage` (plan D1). Every one declares two factor kinds and
 * the staff session age; the founder's power actions (OD-HO-001-04 item 6) also declare a recent
 * sign-in; no other route declares any of the three. The seed half of D1 (a permission only staff
 * roles hold is mounted only under `/manage`) needs the migrated database and lives in
 * `staff-routes.integration.test.ts`.
 */
const ROUTES = apiRoutes(
  { service_name: 'fixora-api', service_version: 'staff-routes', environment: 'development' },
  { checks: [], checkTimeoutMs: 100, draining: () => false },
  stubApiDomains(),
);
const STAFF_PREFIX = '/api/v1/manage/';
const isStaff = (path: string): boolean => path.startsWith(STAFF_PREFIX);

/**
 * OD-HO-001-04 item 6, as plan D6 maps it to operations; founder round 8 (2026-11-08) added
 * retirePolicyVersion, revokeRole and suspendUser (FIX-SEC-004 hand-off H-S2). FIX-RISK-012 D-6
 * declares overrideEligibilityBlock beside them, as ADR-0014 decision 2 asks of the requirement that
 * builds a credential override (the requirement text: a recent sign-in, 15 minutes); the founder
 * sees the list grown by one (hand-off H-3). Changing this list is otherwise the founder's.
 */
const POWER_ACTIONS = [
  'activatePolicyVersion',
  'approvePolicyVersion',
  'assignRole',
  'closeUserAccount',
  'overrideEligibilityBlock',
  'placeRetentionHold',
  'reinstateUser',
  'releaseRetentionHold',
  'retirePolicyVersion',
  'revokeRole',
  'suspendUser',
];

/**
 * The technician self surface (technician.self.* permissions, FIX-SUP-002): the routes that declare
 * the 12-hour technician session age (ADR-0014 note of 2026-11-09, founder round 10 decision 3).
 */
const TECHNICIAN_SELF_ROUTES = [
  'createTechnicianProfile',
  'getMyTechnician',
  'submitTechnicianProfile',
];

describe('the staff-route declaration (AC-01)', () => {
  const staff = ROUTES.filter((route) => isStaff(route.path));

  test('the staff routes are the 47 routes under /manage, every one authenticated', () => {
    expect(staff).toHaveLength(47);
    for (const route of staff) expect(route.auth, route.operationId).toBe('authenticated');
  });

  test('every staff route declares two factor kinds and the staff session age', () => {
    for (const route of staff) {
      expect(route.access?.requiredFactors, route.operationId).toBe(
        STAFF_SESSION_RULES.requiredFactors,
      );
      expect(route.access?.sessionAge, route.operationId).toBe(STAFF_SESSION_RULES.sessionAge);
    }
  });

  test('exactly the founder power actions declare a recent sign-in among the staff routes', () => {
    const recent = ROUTES.filter(
      (route) => isStaff(route.path) && route.access?.recentAuthentication === true,
    )
      .map((route) => route.operationId)
      .sort();
    expect(recent).toEqual(POWER_ACTIONS);
    for (const operationId of POWER_ACTIONS) {
      const route = ROUTES.find((candidate) => candidate.operationId === operationId);
      expect(route !== undefined && isStaff(route.path), operationId).toBe(true);
    }
  });

  test('no route outside /manage declares a staff rule, and only the technician self routes declare the technician session age (homeowner routes unchanged)', () => {
    for (const route of ROUTES.filter((candidate) => !isStaff(candidate.path))) {
      expect(route.access?.requiredFactors, route.operationId).toBeUndefined();
      expect(route.access?.sessionAge, route.operationId).toBe(
        TECHNICIAN_SELF_ROUTES.includes(route.operationId) ? 'technician' : undefined,
      );
      expect(route.access?.recentAuthentication ?? false, route.operationId).toBe(
        HOMEOWNER_RECENT_ROUTES.includes(route.operationId),
      );
    }
  });

  /** The guard over the whole composed table: the key pattern, not a route module's convention. */
  const technicianKeyViolations = (routes: readonly (typeof ROUTES)[number][]): string[] =>
    routes
      .filter(
        (route) =>
          (route.access?.permission.key ?? '').startsWith('technician.self.') &&
          route.access?.sessionAge !== 'technician',
      )
      .map((route) => route.operationId);

  test('every route whose key is technician.self.* declares the technician session age, and only those do', () => {
    expect(technicianKeyViolations(ROUTES)).toEqual([]);
    const byKey = ROUTES.filter((route) =>
      (route.access?.permission.key ?? '').startsWith('technician.self.'),
    )
      .map((route) => route.operationId)
      .sort();
    expect(byKey).toEqual(TECHNICIAN_SELF_ROUTES);
    const declared = ROUTES.filter((route) => route.access?.sessionAge === 'technician')
      .map((route) => route.operationId)
      .sort();
    expect(declared).toEqual(TECHNICIAN_SELF_ROUTES);
    for (const route of ROUTES.filter((candidate) =>
      TECHNICIAN_SELF_ROUTES.includes(candidate.operationId),
    )) {
      expect(isStaff(route.path), route.operationId).toBe(false);
    }
  });

  test('the probe: a technician.self.* route mounted anywhere without the rule is caught', () => {
    const permission = ROUTES.find((route) => route.operationId === 'getMyTechnician')?.access
      ?.permission;
    if (permission === undefined) throw new Error('getMyTechnician is not composed');
    const unflagged = defineRoute({
      method: 'GET',
      path: '/api/v1/probe/technician-eligibility',
      operationId: 'probeTechnicianEligibility',
      auth: 'authenticated',
      access: { permission },
      handle: () => Promise.resolve({ data: { ok: true } }),
    });
    expect(technicianKeyViolations([...ROUTES, unflagged])).toEqual(['probeTechnicianEligibility']);
  });

  test('no staff route declares a key the Authorizer withholds from platform staff (HIGH review M-C)', () => {
    expect(STAFF_WITHHELD_PERMISSION_KEYS.size).toBe(7);
    for (const route of staff) {
      const key = route.access?.permission.key ?? '';
      expect(STAFF_WITHHELD_PERMISSION_KEYS.has(key), `${route.operationId} declares ${key}`).toBe(
        false,
      );
    }
  });

  test('no stream route sits under /manage: a stream cannot declare the staff rules yet (D10)', () => {
    for (const route of staff) expect(route.stream, route.operationId).toBeUndefined();
  });
});

/**
 * The homeowner routes that declare a recent sign-in themselves (OD-HO-001-04 item 6 for the
 * homeowner): FIX-HO-021 D7's gate route. They declare neither staff rule.
 */
const HOMEOWNER_RECENT_ROUTES: readonly string[] = ['confirmRecentSignIn'];

/** The pipeline's clock, so session ages are exact. */
const NOW = new Date('2026-11-07T18:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const facts = (
  startedMinutesAgo: number | undefined,
  factors: readonly ('email_code' | 'password' | 'passkey' | 'totp' | 'oauth' | 'other')[],
  authenticatedMinutesAgo = 1,
) => ({
  authenticatedAt: ago(authenticatedMinutesAgo),
  factors,
  emailVerified: true,
  ...(startedMinutesAgo === undefined ? {} : { sessionStartedAt: ago(startedMinutesAgo) }),
});

const PRINCIPALS = {
  staff: { subject: 'staff-ok', authentication: facts(60, ['email_code', 'totp']) },
  'one-factor': { subject: 'staff-one', authentication: facts(60, ['email_code']) },
  passkey: { subject: 'staff-passkey', authentication: facts(60, ['passkey']) },
  // HIGH review M-A and M-B (lead ruling 2026-11-07): two kinds, at least one an authenticator
  'email-password': {
    subject: 'staff-email-password',
    authentication: facts(60, ['email_code', 'password']),
  },
  'email-oauth': {
    subject: 'staff-email-oauth',
    authentication: facts(60, ['email_code', 'oauth']),
  },
  'email-other': {
    subject: 'staff-email-other',
    authentication: facts(60, ['email_code', 'other']),
  },
  'passkey-email': {
    subject: 'staff-passkey-email',
    authentication: facts(60, ['passkey', 'email_code']),
  },
  'too-old': { subject: 'staff-old', authentication: facts(8 * 60 + 1, ['email_code', 'totp']) },
  'old-fresh-factor': {
    subject: 'staff-old-fresh',
    authentication: facts(9 * 60, ['email_code', 'totp'], 0),
  },
  'no-start': {
    subject: 'staff-no-start',
    authentication: facts(undefined, ['email_code', 'totp']),
  },
  'no-facts': { subject: 'staff-no-facts' },
  // a homeowner as the founder allows: one factor, a session begun 29 days ago (OD-HO-001-04 item 7)
  homeowner: {
    subject: 'homeowner',
    authentication: facts(29 * 24 * 60, ['email_code'], 29 * 24 * 60),
  },
} as const;
type Who = keyof typeof PRINCIPALS;

const STAFF_REFUSALS = new Set([
  'AUTH_MULTI_FACTOR_REQUIRED',
  'AUTH_SESSION_TOO_OLD',
  'AUTH_RECENT_SIGN_IN_REQUIRED',
]);

/** Stands in for the database an idempotent route needs; no request in this suite may reach it. */
const UNREACHABLE_DATABASE = new Proxy({} as Database, {
  get(_target, property) {
    if (property === 'then') return undefined;
    throw new Error(`the staff-route suite reached the database (${String(property)})`);
  },
});

let server: ApiServer;
let base: string;
beforeAll(async () => {
  server = createApiServer({
    router: createRouter(ROUTES),
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
      level: 'error',
    }),
    provider: createFakeAuthenticationProvider({
      credentials: Object.fromEntries(
        Object.entries(PRINCIPALS).map(([token, record]) => [`token-${token}`, record]),
      ),
    }),
    // deny everything: a request that passed the staff rules ends at authorisation, and nothing runs
    authorizer: DENY_ALL_AUTHORIZER,
    actorResolver: createStubActorResolver(),
    database: UNREACHABLE_DATABASE,
    wallClock: () => NOW,
    settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
  });
  const address = await server.listen(0);
  base = `http://127.0.0.1:${String(address.port)}`;
});
afterAll(async () => {
  await server.close(500);
});

const ID = '00000000-0000-4000-8000-000000000001';

/** The stable code a route answers `who`; GET without a body, a command with `{}` and no key. */
async function answer(route: (typeof ROUTES)[number], who: Who): Promise<string> {
  const path = route.path.replace(/:([A-Za-z0-9_]+)/g, ID);
  const response = await fetch(`${base}${path}`, {
    method: route.method,
    headers: {
      authorization: `Bearer token-${who}`,
      ...(route.body === 'json' ? { 'content-type': 'application/json' } : {}),
    },
    ...(route.body === 'json' ? { body: '{}' } : {}),
  });
  if (response.status < 400) return `HTTP_${String(response.status)}`;
  const body = (await response.json()) as { error?: { code?: string } };
  return body.error?.code ?? `HTTP_${String(response.status)}`;
}

const authenticatedRoutes = ROUTES.filter(
  (route) => route.auth === 'authenticated' && route.stream === undefined,
);
const staffRoutes = authenticatedRoutes.filter((route) => isStaff(route.path));
const otherRoutes = authenticatedRoutes.filter((route) => !isStaff(route.path));

describe('every staff route through the real pipeline (AC-02, AC-03)', () => {
  test.each(staffRoutes.map((route) => [route.operationId, route] as const))(
    '%s refuses a missing factor and an old session, and passes two factors in a young session',
    async (_operationId, route) => {
      expect(await answer(route, 'one-factor')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      // a passkey counts as one factor (ADR-0014 open decision, engineering default; D9)
      expect(await answer(route, 'passkey')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      // no authenticator kind, or an unknown vendor factor: refused (HIGH review M-A, M-B)
      expect(await answer(route, 'email-password')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      expect(await answer(route, 'email-oauth')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      expect(await answer(route, 'email-other')).toBe('AUTH_MULTI_FACTOR_REQUIRED');
      expect(await answer(route, 'too-old')).toBe('AUTH_SESSION_TOO_OLD');
      expect(await answer(route, 'old-fresh-factor')).toBe('AUTH_SESSION_TOO_OLD');
      expect(await answer(route, 'no-start')).toBe('AUTH_SESSION_TOO_OLD');
      expect(await answer(route, 'no-facts')).toBe('AUTH_SESSION_TOO_OLD');
      expect(await answer(route, 'homeowner')).toBe('AUTH_SESSION_TOO_OLD');
      // past the staff rules: the deny-all authoriser (or the body and key checks before it) answers
      for (const who of ['staff', 'passkey-email'] as const) {
        const passed = await answer(route, who);
        expect(
          STAFF_REFUSALS.has(passed),
          `${route.operationId} answered ${passed} to ${who}`,
        ).toBe(false);
      }
    },
  );
});

describe('every other authenticated route is unchanged (AC-06)', () => {
  test.each(otherRoutes.map((route) => [route.operationId, route] as const))(
    '%s lets a one-factor 29-day homeowner session past the staff rules',
    async (_operationId, route) => {
      for (const who of [
        'homeowner',
        'one-factor',
        'email-other',
        'no-start',
        'no-facts',
      ] as const) {
        const code = await answer(route, who);
        // a homeowner route that declares recency answers its own rule; never a staff rule
        const own =
          HOMEOWNER_RECENT_ROUTES.includes(route.operationId) &&
          code === 'AUTH_RECENT_SIGN_IN_REQUIRED';
        // a technician self route answers its own age rule (the technician session age, 12 hours)
        const technicianAge =
          TECHNICIAN_SELF_ROUTES.includes(route.operationId) && code === 'AUTH_SESSION_TOO_OLD';
        expect(
          STAFF_REFUSALS.has(code) && !own && !technicianAge,
          `${route.operationId} answered ${code} to ${who}`,
        ).toBe(false);
      }
    },
  );

  test('the recent-sign-in window is untouched by this requirement', () => {
    expect(RECENT_AUTHENTICATION_WINDOW_MS).toBe(15 * 60 * 1000);
  });
});
