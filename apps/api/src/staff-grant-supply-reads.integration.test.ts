import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  type AuthenticationFacts,
  type AuthorizationResource,
  authenticatedPrincipal,
  definePermission,
  enforceStaffGrantStrength,
} from '@fixora/platform-auth';
import { isAppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { apiRoutes } from './routes/index.js';
import { stubApiDomains } from './test-support/domains.js';
import {
  type IdentityApi,
  PROVIDER,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * G-ID-009-3 (Wave 8 register; raised by the FIX-ID-009 review, 2026-11-30): "a principal whose access
 * to a route comes from a staff-kind role must hold a staff session (a second factor and the
 * eight-hour limit)", proved on the six Supply technician reads that are not staff routes, over the
 * real pipeline, the real PostgreSQL, the migrated seeds (the `ops_agent` role of migration 0102) and
 * the real Customer & Identity `Authorizer`.
 *
 * The rule that closes it is the grant-aware staff strength rule of FIX-SEC-004 hand-off H-S1
 * (ADR-0014 note of 2026-11-09): the authoriser names the grant that allowed (`allowedBy`), the
 * platform-scope `ops_agent` or `platform_admin` grant on an organization-typed key is a staff grant
 * (`organizationDecision`, R17 (b)), and the pipeline wraps every authoriser in
 * `enforceStaffGrantStrength`, so the allow is refused with `AUTH_MULTI_FACTOR_REQUIRED` or
 * `AUTH_SESSION_TOO_OLD` unless the session shows the staff factors and age. These tests pin that
 * behaviour where the gap said it was missing, and pin, from the seeds, that a principal holding only
 * staff roles is allowed nothing at all on a weak session, on any key, so a later non-staff route on a
 * staff-held key is covered with no change here.
 */

const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const hours = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString();
const SESSIONS = {
  'one-factor': {
    authenticatedAt: minutes(1),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutes(1),
  },
  'too-old': {
    authenticatedAt: minutes(1),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: hours(9),
  },
  // a homeowner-style or partner-style sign-in: one factor, 29 days old
  'partner-29-days': {
    authenticatedAt: hours(29 * 24),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: hours(29 * 24),
  },
} as const satisfies Record<string, AuthenticationFacts>;

/** The six routes the register names: not under `/manage`, keys shared with `contractor_admin`. */
const SIX_READS = [
  ['listTechnicians', 'contractor'],
  ['getTechnician', ''],
  ['getTechnicianSkills', '/skills'],
  ['getTechnicianAvailability', '/availability'],
  ['getTechnicianServiceZones', '/service-zones'],
  ['getTechnicianEligibility', '/eligibility'],
] as const;

const ROUTES = apiRoutes(
  { service_name: 'fixora-api', service_version: 'g-id-009-3', environment: 'development' },
  { checks: [], checkTimeoutMs: 100, draining: () => false },
  stubApiDomains(),
);
const MANAGE = '/api/v1/manage/';

describe('G-ID-009-3: a staff-kind grant needs a staff session on the non-staff Supply reads', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let companyA: Company;
  let companyB: Company;
  let technicianA: string;
  let technicianB: string;
  let agent: Person;
  /** An operations agent who is also the administrator of company A. */
  let agentAdminOfA: Person;

  const grantPlatformRole = async (person: Person, role: 'ops_agent' | 'platform_admin') => {
    const rows = await world.sql<{ id: string }>(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = $2 AND kind = 'staff' RETURNING id",
      [person.userId, role],
    );
    if (rows.length !== 1) throw new Error(`no staff role ${role}`);
  };
  const as = (person: Person, session: keyof typeof SESSIONS): Person => ({
    ...person,
    principal: sessionAs(person.principal, session),
  });
  const read = (
    who: Person,
    operationId: string,
    suffix: string,
    technicianId: string,
    company: Company,
  ) =>
    suffix === 'contractor'
      ? world.get(who, operationId, `/contractors/${company.id}/technicians`)
      : world.get(who, operationId, `/technicians/${technicianId}${suffix}`);

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
    world = new SupplyWorld(a());
    await world.start();
    // the subject is the real Customer & Identity authoriser behind the real pipeline, never a fake
    expect(a().authorizer.real).toBe(true);
    companyA = await world.company();
    companyB = await world.company();
    technicianA = (await world.invite(companyA)).id;
    technicianB = (await world.invite(companyB)).id;
    agent = await world.user();
    await grantPlatformRole(agent, 'ops_agent');
    agentAdminOfA = await world.member(companyA.id, 'contractor_admin');
    await grantPlatformRole(agentAdminOfA, 'ops_agent');
  });
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    world.reset();
  });

  test('the six reads are composed outside /manage, are not staff routes, and use the two shared keys', () => {
    const pinned = readFileSync(new URL('./pins/staff-routes.txt', import.meta.url), 'utf8')
      .split('\n')
      .map((line) => line.trim());
    for (const [operationId] of SIX_READS) expect(pinned, operationId).not.toContain(operationId);
    for (const [operationId] of SIX_READS) {
      const route = ROUTES.find((candidate) => candidate.operationId === operationId);
      expect(route, operationId).toBeDefined();
      expect(route?.path.startsWith(MANAGE), operationId).toBe(false);
      expect(route?.access?.requiredFactors, operationId).toBeUndefined();
      expect(route?.access?.sessionAge, operationId).toBeUndefined();
      expect(['technician.read', 'technician.eligibility.read'], operationId).toContain(
        route?.access?.permission.key,
      );
    }
  });

  test.each([
    { role: 'ops_agent', who: 'agent' },
    { role: 'platform_admin', who: 'reviewer' },
  ] as const)(
    '$role: every one of the six reads is refused on a one-factor session and on a session older than eight hours, and answers 200 on a staff session',
    async ({ role, who }) => {
      const person = who === 'agent' ? agent : world.reviewer;
      for (const [operationId, suffix] of SIX_READS) {
        for (const [technician, company] of [
          [technicianA, companyA],
          [technicianB, companyB],
        ] as const) {
          const weak = await read(
            as(person, 'one-factor'),
            operationId,
            suffix,
            technician,
            company,
          );
          expect([weak.status, weak.code], `${role} ${operationId} one-factor`).toEqual([
            401,
            'AUTH_MULTI_FACTOR_REQUIRED',
          ]);
          const old = await read(as(person, 'too-old'), operationId, suffix, technician, company);
          expect([old.status, old.code], `${role} ${operationId} too-old`).toEqual([
            401,
            'AUTH_SESSION_TOO_OLD',
          ]);
          const partnerLike = await read(
            as(person, 'partner-29-days'),
            operationId,
            suffix,
            technician,
            company,
          );
          expect([partnerLike.status, partnerLike.code], `${role} ${operationId} 29 days`).toEqual([
            401,
            'AUTH_SESSION_TOO_OLD',
          ]);
          const strong = await read(person, operationId, suffix, technician, company);
          expect(
            strong.status,
            `${role} ${operationId} staff session ${JSON.stringify(strong.body)}`,
          ).toBe(200);
        }
      }
    },
  );

  test("a company's administrator keeps reading its own technicians on a one-factor 29-day session (no staff rule lands on a partner grant)", async () => {
    for (const [operationId, suffix] of SIX_READS) {
      const own = await read(
        as(companyA.admin, 'partner-29-days'),
        operationId,
        suffix,
        technicianA,
        companyA,
      );
      expect(own.status, `${operationId} ${JSON.stringify(own.body)}`).toBe(200);
      const foreign = await read(
        as(companyA.admin, 'partner-29-days'),
        operationId,
        suffix,
        technicianB,
        companyB,
      );
      expect([foreign.status, foreign.code], operationId).toEqual([403, 'AUTH_FORBIDDEN']);
    }
  });

  test('an operations agent who is also a company administrator acts as that administrator in that company only; elsewhere the staff grant needs the staff session', async () => {
    for (const [operationId, suffix] of SIX_READS) {
      const weak = as(agentAdminOfA, 'one-factor');
      const own = await read(weak, operationId, suffix, technicianA, companyA);
      expect(own.status, `${operationId} own company`).toBe(200);
      const foreign = await read(weak, operationId, suffix, technicianB, companyB);
      expect([foreign.status, foreign.code], `${operationId} other company`).toEqual([
        401,
        'AUTH_MULTI_FACTOR_REQUIRED',
      ]);
      const strong = await read(agentAdminOfA, operationId, suffix, technicianB, companyB);
      expect(strong.status, `${operationId} other company, staff session`).toBe(200);
    }
  });

  /**
   * The general statement, from the seeds: for every permission a staff role holds, a principal whose
   * only roles are staff roles is allowed nothing on a weak session, through the authoriser exactly
   * as the pipeline composes it (`enforceStaffGrantStrength` over the real authoriser). Any allow it
   * gets on a staff session names a staff grant. A future route outside `/manage` on any of these keys
   * is therefore covered without a change here.
   */
  test.each([
    { role: 'ops_agent', minKeys: 21, minAllows: 15 },
    { role: 'platform_admin', minKeys: 40, minAllows: 30 },
  ] as const)(
    '$role alone: on every key the role holds, a weak session is never allowed; a staff session is allowed only through a staff grant',
    async ({ role, minKeys, minAllows }) => {
      // registration assigns the homeowner role (OD-ID-002-03); revoked here, so every grant this
      // person holds is the staff role under test (a key the person also holds as a homeowner is
      // allowed through the homeowner grant by design, H-S1, and is not a staff decision)
      const person = await world.user();
      await grantPlatformRole(person, role);
      await world.sql(
        "UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND role_id IN (SELECT id FROM identity.roles WHERE kind <> 'staff')",
        [person.userId],
      );
      const held = await world.sql<{ kind: string }>(
        'SELECT DISTINCT r.kind FROM identity.role_assignments ra JOIN identity.roles r ON r.id = ra.role_id WHERE ra.user_id = $1 AND ra.revoked_at IS NULL',
        [person.userId],
      );
      expect(held.map((row) => row.kind)).toEqual(['staff']);
      const keys = await world.sql<{ key: string; resource_type: string | null }>(
        "SELECT p.key, p.resource_type FROM identity.permissions p JOIN identity.role_permissions rp ON rp.permission_id = p.id JOIN identity.roles r ON r.id = rp.role_id WHERE r.key = $1 AND r.kind = 'staff' ORDER BY p.key",
        [role],
      );
      expect(keys.length).toBeGreaterThan(minKeys);
      const pipelineAuthorizer = enforceStaffGrantStrength(a().authorizer, {
        now: () => new Date(),
      });
      const facts = (name: keyof typeof SESSIONS | 'staff'): AuthenticationFacts =>
        name === 'staff'
          ? {
              authenticatedAt: minutes(1),
              factors: ['email_code', 'totp'],
              emailVerified: false,
              sessionStartedAt: minutes(1),
            }
          : SESSIONS[name];
      const identity = { provider: PROVIDER, subject: person.principal.subject };
      let strongAllows = 0;
      for (const { key, resource_type: type } of keys) {
        const resource: AuthorizationResource | undefined =
          type === null || type === 'organization' ? undefined : { type, id: randomUUID() };
        const request = (name: keyof typeof SESSIONS | 'staff') => ({
          principal: authenticatedPrincipal(identity, facts(name)),
          permission: definePermission({
            key,
            owner: 'g-id-009-3-test',
            description: 'A permission under test.',
          }),
          ...(resource === undefined ? {} : { resource }),
          ...(type === 'organization' ? { organizationId: companyB.id } : {}),
        });
        for (const weak of ['one-factor', 'too-old', 'partner-29-days'] as const) {
          const outcome = await pipelineAuthorizer.decide(request(weak)).then(
            (decision) => decision.kind,
            (error: unknown) => (isAppError(error) ? error.code : String(error)),
          );
          expect(
            ['deny', 'AUTH_MULTI_FACTOR_REQUIRED', 'AUTH_SESSION_TOO_OLD'],
            `${role} ${key} ${weak}`,
          ).toContain(outcome);
        }
        const strong = await pipelineAuthorizer.decide(request('staff'));
        if (strong.kind === 'allow') {
          strongAllows += 1;
          expect(strong.allowedBy?.roleKind, `${role} ${key}`).toBe('staff');
        }
      }
      expect(strongAllows).toBeGreaterThan(minAllows);
    },
  );
});
