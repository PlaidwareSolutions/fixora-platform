import { randomUUID } from 'node:crypto';
import {
  SUPPLY_PERMISSIONS,
  type SupplyApplication,
} from '@fixora/domain-marketplace-supply/application';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { apiRoutes } from './routes/index.js';
import { supplyRoutes } from './routes/supply.js';
import { stubApiDomains } from './test-support/domains.js';
import { type IdentityApi, sessionAs, startIdentityApi } from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-SUP-005 acceptance criterion 1: every Marketplace Supply route has allow and deny cases, over
 * the real pipeline, the real PostgreSQL and the real Customer & Identity `Authorizer` with the
 * migrated seeds (ADR-0012 R9 as amended: the organization is `supply.contractors.id`, resolved from
 * the resource by the route). One row per route (48: 32 public-side, 16 staff; FIX-SUP-006 added
 * the two technician-self availability routes and the four reference-data and skill-revision staff
 * routes, and review m2's staff fallback write; the administrator write is retired: it refuses everyone). An **allow** is a
 * success that writes (a read answers 200 with data), never merely "authorised". Every **deny** is
 * run first, and the fingerprint of everything the request could have written (state, versions,
 * operation records, audit rows, outbox rows, confirmations, evidence) must be identical afterwards.
 *
 * The harness fakes the Trust & Risk ports here (they are not the subject: the policy-version and
 * failure suites use the real adapters); the authorisation, the organization resolution, the
 * Identity memberships and the state machines are real.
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
  // FIX-SUP-006: two factors and a young session, but the last sign-in is older than the 15-minute
  // window of a staff power action (ADR-0014 decision 2)
  'not-recent': {
    authenticatedAt: minutes(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(20),
  },
} as const;

interface Cast {
  /** Staff: `platform_admin`, two factors, a young session. */
  readonly staff: Person;
  readonly staffOneFactor: Person;
  readonly staffTooOld: Person;
  /** FIX-SUP-006: staff whose last sign-in is older than the power-action window. */
  readonly staffNotRecent: Person;
  /** A signed-in user with no role. */
  readonly stranger: Person;
  readonly a: Company;
  /** A second technician-role member of A who is no technician row (another technician). */
  readonly colleague: Person;
  /** A former technician-role member of A: assignment revoked, membership ended. */
  readonly removed: Person;
  readonly b: Company;
}

interface Attempt {
  readonly label: string;
  /** `undefined` is an anonymous call. */
  readonly who: Person | undefined;
  /** A body replacing the case's own for this attempt (a current version after the allowed call). */
  readonly body?: unknown;
  /** The caller's account is suspended for the duration of the call. */
  readonly suspended?: boolean;
  readonly status: number;
  readonly code?: string;
}

interface Ids {
  readonly technicians?: readonly string[];
  readonly credentials?: readonly string[];
  readonly contractors?: readonly string[];
}

interface Case {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly body?: unknown;
  readonly ids: Ids;
  /** The first allowed call of a mutating row executes it; reads may list several. */
  readonly allow: readonly {
    readonly label: string;
    readonly who: Person;
    readonly status: number;
  }[];
  readonly deny: readonly Attempt[];
  /** Denials that only make sense after the allowed call has run. */
  readonly afterAllow?: readonly Attempt[];
  /** True when the allowed call must change what the fingerprint reads. */
  readonly writes: boolean;
  /**
   * A count of rows the call could create that the fingerprint's ids cannot name (a new contractor,
   * trade or skill): unchanged by every deny, changed by an allowed call that writes.
   */
  readonly created?: () => Promise<string>;
}

interface Row {
  readonly operationId: string;
  readonly permission: string;
  readonly kind: 'public' | 'staff';
  readonly make: (cast: Cast, world: SupplyWorld) => Promise<Case>;
}

const FORBIDDEN = { status: 403, code: 'AUTH_FORBIDDEN' } as const;
const UNAUTHENTICATED = { status: 401, code: 'AUTH_REQUIRED' } as const;

describe('FIX-SUP-005 the Supply authorization matrix (acceptance criterion 1)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let cast: Cast;
  /** The attempts the rows ran, so the matrix cannot shrink without this file changing. */
  const executed = { allow: 0, deny: 0 };

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
    world = new SupplyWorld(a());
    await world.start();
    const staff = world.reviewer;
    const companyA = await world.company();
    const companyB = await world.company();
    // a former member: the assignment is revoked, then the membership ends (the guards require this order)
    const removed = await world.member(companyA.id, 'technician');
    await world.sql(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_id = $2',
      [removed.userId, companyA.id],
    );
    await world.endMembership(companyA.id, removed.userId);
    cast = {
      staff,
      staffOneFactor: { ...staff, principal: sessionAs(staff.principal, 'one-factor') },
      staffTooOld: { ...staff, principal: sessionAs(staff.principal, 'too-old') },
      staffNotRecent: { ...staff, principal: sessionAs(staff.principal, 'not-recent') },
      stranger: await world.user(),
      a: companyA,
      colleague: await world.member(companyA.id, 'technician'),
      removed,
      b: companyB,
    };
  });
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    world.reset();
  });

  /** The standard denials of an administrator-key route against company A's resource. */
  const adminDeny = (c: Cast, mutating: boolean): Attempt[] => [
    { label: 'anonymous', who: undefined, ...UNAUTHENTICATED },
    { label: 'no role', who: c.stranger, ...FORBIDDEN },
    { label: 'wrong role (technician of A)', who: c.a.tech, ...FORBIDDEN },
    { label: 'wrong role (another technician of A)', who: c.colleague, ...FORBIDDEN },
    { label: 'wrong organization (administrator of B)', who: c.b.admin, ...FORBIDDEN },
    { label: 'wrong organization (technician of B)', who: c.b.tech, ...FORBIDDEN },
    { label: 'removed member of A (membership ended)', who: c.removed, ...FORBIDDEN },
    ...(mutating
      ? [{ label: 'suspended administrator of A', who: c.a.admin, suspended: true, ...FORBIDDEN }]
      : []),
  ];
  /** The denials of a `contractor.read` route: a technician of A is allowed here. */
  const contractorReadDeny = (c: Cast): Attempt[] => [
    { label: 'anonymous', who: undefined, ...UNAUTHENTICATED },
    { label: 'no role', who: c.stranger, ...FORBIDDEN },
    { label: 'wrong organization (administrator of B)', who: c.b.admin, ...FORBIDDEN },
    { label: 'wrong organization (technician of B)', who: c.b.tech, ...FORBIDDEN },
    { label: 'removed member of A (membership ended)', who: c.removed, ...FORBIDDEN },
  ];
  /** The denials of a technician-self route. */
  const selfDeny = (c: Cast): Attempt[] => [
    { label: 'anonymous', who: undefined, ...UNAUTHENTICATED },
    { label: 'no role', who: c.stranger, ...FORBIDDEN },
    { label: 'wrong role (administrator of A)', who: c.a.admin, ...FORBIDDEN },
    { label: 'wrong organization (technician of B)', who: c.b.tech, ...FORBIDDEN },
    { label: 'wrong organization (administrator of B)', who: c.b.admin, ...FORBIDDEN },
    { label: 'removed member of A (membership ended)', who: c.removed, ...FORBIDDEN },
  ];
  /** The denials of a staff power action: a staff route's, and a sign-in older than 15 minutes. */
  const powerDeny = (c: Cast): Attempt[] => [
    ...staffDeny(c),
    {
      label: 'staff whose last sign-in is older than 15 minutes',
      who: c.staffNotRecent,
      status: 401,
      code: 'AUTH_RECENT_SIGN_IN_REQUIRED',
    },
  ];
  /**
   * FIX-SUP-006: the denials of a technician-self availability route on the record of `owner`. Every
   * non-owner who could be thought to reach it is refused with the same 403 AUTH_FORBIDDEN: a
   * colleague of the same company (holds the key, not the record), the company's administrator, a
   * technician of another company, an unknown or removed person.
   */
  const ownAvailabilityDeny = (c: Cast): Attempt[] => [
    ...selfDeny(c),
    { label: 'self vs other (another technician of A)', who: c.colleague, ...FORBIDDEN },
    { label: 'self vs other (the first technician of A)', who: c.a.tech, ...FORBIDDEN },
    // review m3: staff hold no technician-self key, so platform scope reaches no one's own record
    { label: 'staff (platform_admin holds no self key)', who: c.staff, ...FORBIDDEN },
  ];
  /** The denials of a staff route. */
  const staffDeny = (c: Cast): Attempt[] => [
    { label: 'anonymous', who: undefined, ...UNAUTHENTICATED },
    { label: 'no role', who: c.stranger, ...FORBIDDEN },
    { label: 'administrator of A', who: c.a.admin, ...FORBIDDEN },
    { label: 'technician of A', who: c.a.tech, ...FORBIDDEN },
    { label: 'administrator of B (another organization)', who: c.b.admin, ...FORBIDDEN },
    { label: 'removed member of A (membership ended)', who: c.removed, ...FORBIDDEN },
    {
      label: 'staff without a second factor',
      who: c.staffOneFactor,
      status: 401,
      code: 'AUTH_MULTI_FACTOR_REQUIRED',
    },
    {
      label: 'staff with a session older than the limit',
      who: c.staffTooOld,
      status: 401,
      code: 'AUTH_SESSION_TOO_OLD',
    },
  ];

  const contractorCount = async (): Promise<string> =>
    (await world.sql<{ n: string }>('SELECT count(*)::text AS n FROM supply.contractors'))[0]?.n ??
    '';
  const zoneBody = (version: unknown) => ({ expected_version: version, zones: [] });
  const tradeCount = async (): Promise<string> =>
    (await world.sql<{ n: string }>('SELECT count(*)::text AS n FROM supply.trades'))[0]?.n ?? '';
  const skillCount = async (): Promise<string> =>
    (await world.sql<{ n: string }>('SELECT count(*)::text AS n FROM supply.skills'))[0]?.n ?? '';
  /** FIX-SUP-007: the retired trades and skills (a denial retires nothing, an allow one). */
  const retiredCount = async (): Promise<string> =>
    (
      await world.sql<{ n: string }>(
        'SELECT ((SELECT count(*) FROM supply.trades WHERE retired_at IS NOT NULL) + (SELECT count(*) FROM supply.skills WHERE retired_at IS NOT NULL))::text AS n',
      )
    )[0]?.n ?? '';
  let codeSequence = 0;
  /** A fresh opaque fixture code (the suite shares one database). */
  const fixtureCode = (prefix: string): string => {
    codeSequence += 1;
    return `${prefix}_${String(codeSequence)}_${randomUUID()
      .slice(0, 6)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, 'X')}`;
  };

  const rows: readonly Row[] = [
    // ---- public side: contractor ------------------------------------------------------------
    {
      operationId: 'getContractor',
      permission: 'contractor.read',
      kind: 'public',
      make: (c) =>
        Promise.resolve({
          method: 'GET',
          path: `/contractors/${c.a.id}`,
          ids: { contractors: [c.a.id] },
          allow: [
            { label: 'administrator of A', who: c.a.admin, status: 200 },
            { label: 'technician of A', who: c.a.tech, status: 200 },
            { label: 'staff', who: c.staff, status: 200 },
          ],
          deny: contractorReadDeny(c),
          writes: false,
        }),
    },
    {
      operationId: 'updateContractorProfile',
      permission: 'contractor.update',
      kind: 'public',
      make: async (c, w) => {
        const company = await w.company();
        const version = (await w.get(company.admin, 'getContractor', `/contractors/${company.id}`))
          .data.version;
        return {
          method: 'POST',
          path: `/contractors/${company.id}/profile`,
          body: { expected_version: version, legal_name: 'Fixture Heating Renamed LLC' },
          ids: { contractors: [company.id] },
          allow: [{ label: 'administrator', who: company.admin, status: 200 }],
          deny: [
            { label: 'anonymous', who: undefined, ...UNAUTHENTICATED },
            { label: 'no role', who: c.stranger, ...FORBIDDEN },
            { label: 'wrong role (technician)', who: company.tech, ...FORBIDDEN },
            { label: 'wrong organization (administrator of A)', who: c.a.admin, ...FORBIDDEN },
            { label: 'wrong organization (technician of B)', who: c.b.tech, ...FORBIDDEN },
            { label: 'removed member of A (membership ended)', who: c.removed, ...FORBIDDEN },
            { label: 'suspended administrator', who: company.admin, suspended: true, ...FORBIDDEN },
          ],
          writes: true,
        };
      },
    },
    {
      operationId: 'getContractorAgreement',
      permission: 'contractor.read',
      kind: 'public',
      make: (c) =>
        Promise.resolve({
          method: 'GET',
          path: `/contractors/${c.a.id}/agreement`,
          ids: { contractors: [c.a.id] },
          allow: [
            { label: 'administrator of A', who: c.a.admin, status: 200 },
            { label: 'technician of A', who: c.a.tech, status: 200 },
            { label: 'staff', who: c.staff, status: 200 },
          ],
          deny: contractorReadDeny(c),
          writes: false,
        }),
    },
    {
      operationId: 'acceptContractorAgreement',
      permission: 'contractor.agreement.accept',
      kind: 'public',
      make: (c, w) => {
        // the allowed call needs an active version; the denials are decided before it is read
        w.api.supply.control.agreement = 'FIXTURE-VERSION-1';
        return Promise.resolve({
          method: 'POST',
          path: `/contractors/${c.a.id}/agreement/acceptance`,
          body: { version_label: 'FIXTURE-VERSION-1' },
          ids: { contractors: [c.a.id] },
          allow: [{ label: 'administrator of A', who: c.a.admin, status: 201 }],
          deny: [
            ...adminDeny(c, true),
            // an acceptance is the company's own act: staff hold no key to record one for it
            { label: 'staff (not the company)', who: c.staff, ...FORBIDDEN },
          ],
          writes: true,
        });
      },
    },
    {
      operationId: 'getContractorServiceZones',
      permission: 'contractor.read',
      kind: 'public',
      make: (c) =>
        Promise.resolve({
          method: 'GET',
          path: `/contractors/${c.a.id}/service-zones`,
          ids: { contractors: [c.a.id] },
          allow: [
            { label: 'administrator of A', who: c.a.admin, status: 200 },
            { label: 'technician of A', who: c.a.tech, status: 200 },
            { label: 'staff', who: c.staff, status: 200 },
          ],
          deny: contractorReadDeny(c),
          writes: false,
        }),
    },
    {
      operationId: 'setContractorServiceZones',
      permission: 'service-zone.set',
      kind: 'public',
      make: async (c, w) => {
        const company = await w.company();
        const version = (
          await w.get(
            company.admin,
            'getContractorServiceZones',
            `/contractors/${company.id}/service-zones`,
          )
        ).data.version;
        return {
          method: 'POST',
          path: `/contractors/${company.id}/service-zones`,
          body: zoneBody(version),
          ids: { contractors: [company.id] },
          allow: [{ label: 'administrator', who: company.admin, status: 200 }],
          deny: [
            { label: 'anonymous', who: undefined, ...UNAUTHENTICATED },
            { label: 'no role', who: c.stranger, ...FORBIDDEN },
            { label: 'wrong role (technician)', who: company.tech, ...FORBIDDEN },
            { label: 'wrong organization (administrator of A)', who: c.a.admin, ...FORBIDDEN },
            { label: 'wrong organization (technician of B)', who: c.b.tech, ...FORBIDDEN },
            { label: 'removed member of A (membership ended)', who: c.removed, ...FORBIDDEN },
            { label: 'suspended administrator', who: company.admin, suspended: true, ...FORBIDDEN },
          ],
          writes: true,
        };
      },
    },
    {
      operationId: 'submitContractorCredential',
      permission: 'credential.submit',
      kind: 'public',
      make: (c) =>
        Promise.resolve({
          method: 'POST',
          path: `/contractors/${c.a.id}/credentials`,
          body: { credential_code: 'FIXTURE_OTHER', kind: 'OTHER' },
          ids: { contractors: [c.a.id] },
          allow: [{ label: 'administrator of A', who: c.a.admin, status: 201 }],
          deny: adminDeny(c, true),
          writes: true,
        }),
    },
    {
      operationId: 'recordInsurance',
      permission: 'credential.submit',
      kind: 'public',
      make: (c) =>
        Promise.resolve({
          method: 'POST',
          path: `/contractors/${c.a.id}/insurance`,
          body: {
            credential_code: 'FIXTURE_INSURANCE',
            carrier_name: 'Fixture Carrier',
            policy_number: 'FIXTURE-POLICY-1',
            effective_at: '2026-01-01T00:00:00Z',
            expires_at: '2035-01-01T00:00:00Z',
          },
          ids: { contractors: [c.a.id] },
          allow: [{ label: 'administrator of A', who: c.a.admin, status: 201 }],
          deny: adminDeny(c, true),
          writes: true,
        }),
    },
    {
      operationId: 'inviteTechnician',
      permission: 'technician.invite',
      kind: 'public',
      make: (c) =>
        Promise.resolve({
          method: 'POST',
          path: `/contractors/${c.a.id}/technicians`,
          ids: { contractors: [c.a.id] },
          allow: [{ label: 'administrator of A', who: c.a.admin, status: 201 }],
          deny: adminDeny(c, true),
          writes: true,
        }),
    },
    {
      operationId: 'getServiceZoneOptions',
      permission: 'service-zone.set',
      kind: 'public',
      make: (c) =>
        Promise.resolve({
          method: 'GET',
          path: `/contractors/${c.a.id}/service-zone-options`,
          ids: { contractors: [c.a.id] },
          allow: [
            { label: 'administrator of A', who: c.a.admin, status: 200 },
            { label: 'staff', who: c.staff, status: 200 },
          ],
          deny: adminDeny(c, false),
          writes: false,
        }),
    },
    {
      operationId: 'listTechnicians',
      permission: 'technician.read',
      kind: 'public',
      make: async (c, w) => {
        const technician = await w.invite(c.a);
        return {
          method: 'GET',
          path: `/contractors/${c.a.id}/technicians`,
          ids: { technicians: [technician.id], contractors: [c.a.id] },
          allow: [
            { label: 'administrator of A', who: c.a.admin, status: 200 },
            { label: 'staff', who: c.staff, status: 200 },
          ],
          deny: adminDeny(c, false),
          writes: false,
        };
      },
    },
    {
      operationId: 'listContractorCredentials',
      permission: 'credential.read',
      kind: 'public',
      make: async (c, w) => {
        const credential = await w.credential(c.a, null);
        return {
          method: 'GET',
          path: `/contractors/${c.a.id}/credentials`,
          ids: { credentials: [credential.id], contractors: [c.a.id] },
          allow: [
            { label: 'administrator of A', who: c.a.admin, status: 200 },
            { label: 'staff', who: c.staff, status: 200 },
          ],
          deny: adminDeny(c, false),
          writes: false,
        };
      },
    },
    {
      operationId: 'getMyTechnician',
      permission: 'technician.self.read',
      kind: 'public',
      make: async (c, w) => {
        const person = await w.member(c.a.id, 'technician');
        const technician = await w.technicianAt(c.a, 'PROFILE_STARTED', { person });
        return {
          method: 'GET',
          path: `/contractors/${c.a.id}/technicians/me`,
          ids: { technicians: [technician.id] },
          allow: [{ label: 'the technician', who: person, status: 200 }],
          deny: [
            ...selfDeny(c),
            // another technician of the same company holds the key and finds no record of their own
            {
              label: 'self vs other (another technician of A)',
              who: c.colleague,
              status: 404,
              code: 'SUPPLY_TECHNICIAN_NOT_FOUND',
            },
          ],
          writes: false,
        };
      },
    },
    {
      operationId: 'listClaimableTechnicians',
      permission: 'technician.self.read',
      kind: 'public',
      make: async (c, w) => {
        const slot = await w.invite(c.a);
        const person = await w.member(c.a.id, 'technician');
        const claimed = await w.technicianAt(c.a, 'PROFILE_STARTED', { person });
        return {
          method: 'GET',
          path: `/contractors/${c.a.id}/technicians/claimable`,
          ids: { technicians: [slot.id, claimed.id], contractors: [c.a.id] },
          // authorisation only: both are allowed to read; what each is answered (the oldest open
          // slot, or nothing for a record holder) is asserted in supply-routes.integration.test.ts
          allow: [
            {
              label: 'a technician-role member of A with no record',
              who: c.colleague,
              status: 200,
            },
            { label: 'a technician-role member of A holding a record', who: person, status: 200 },
          ],
          deny: selfDeny(c),
          writes: false,
        };
      },
    },
    // ---- public side: technician reads and replaces ------------------------------------------
    ...(
      [
        ['getTechnician', '', 'technician.read'],
        ['getTechnicianSkills', '/skills', 'technician.read'],
        ['getTechnicianAvailability', '/availability', 'technician.read'],
        ['getTechnicianServiceZones', '/service-zones', 'technician.read'],
        ['listTechnicianCredentials', '/credentials', 'credential.read'],
        ['getTechnicianEligibility', '/eligibility', 'technician.eligibility.read'],
      ] as const
    ).map(([operationId, suffix, permission]): Row => ({
      operationId,
      permission,
      kind: 'public',
      make: async (c, w) => {
        const technician = await w.invite(c.a);
        return {
          method: 'GET',
          path: `/technicians/${technician.id}${suffix}`,
          ids: { technicians: [technician.id], contractors: [c.a.id] },
          allow: [
            { label: 'administrator of A', who: c.a.admin, status: 200 },
            { label: 'staff', who: c.staff, status: 200 },
          ],
          deny: adminDeny(c, false),
          writes: false,
        };
      },
    })),
    {
      operationId: 'assignTechnicianSkills',
      permission: 'technician.skills.set',
      kind: 'public',
      make: async (c, w) => {
        const technician = await w.invite(c.a);
        return {
          method: 'POST',
          path: `/technicians/${technician.id}/skills`,
          body: { expected_version: technician.version, skill_ids: [] },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'administrator of A', who: c.a.admin, status: 200 }],
          deny: adminDeny(c, true),
          writes: false,
        };
      },
    },
    {
      // RETIRED by review m2 (OD-W4-11 A): the operation stays published but no one is allowed, the
      // company's administrator (who holds the key since 0032) and staff included
      operationId: 'setTechnicianAvailability',
      permission: 'technician.availability.set',
      kind: 'public',
      make: async (c, w) => {
        const technician = await w.invite(c.a);
        return {
          method: 'POST',
          path: `/technicians/${technician.id}/availability`,
          body: { expected_version: technician.version, windows: [] },
          ids: { technicians: [technician.id] },
          allow: [],
          deny: [
            ...adminDeny(c, true),
            {
              label: "administrator of A (the technician's own company)",
              who: c.a.admin,
              ...FORBIDDEN,
            },
            { label: 'staff (platform scope)', who: c.staff, ...FORBIDDEN },
          ],
          writes: false,
        };
      },
    },
    {
      operationId: 'setTechnicianServiceZones',
      permission: 'service-zone.set',
      kind: 'public',
      make: async (c, w) => {
        const technician = await w.invite(c.a);
        const version = (
          await w.get(
            c.a.admin,
            'getTechnicianServiceZones',
            `/technicians/${technician.id}/service-zones`,
          )
        ).data.version;
        return {
          method: 'POST',
          path: `/technicians/${technician.id}/service-zones`,
          body: zoneBody(version),
          ids: { technicians: [technician.id], contractors: [c.a.id] },
          allow: [{ label: 'administrator of A', who: c.a.admin, status: 200 }],
          deny: adminDeny(c, true),
          writes: false,
        };
      },
    },
    {
      operationId: 'submitTechnicianCredential',
      permission: 'credential.submit',
      kind: 'public',
      make: async (c, w) => {
        const technician = await w.invite(c.a);
        return {
          method: 'POST',
          path: `/technicians/${technician.id}/credentials`,
          body: { credential_code: 'FIXTURE_OTHER', kind: 'OTHER' },
          ids: { technicians: [technician.id], contractors: [c.a.id] },
          allow: [{ label: 'administrator of A', who: c.a.admin, status: 201 }],
          deny: adminDeny(c, true),
          writes: true,
        };
      },
    },
    {
      operationId: 'deactivateTechnician',
      permission: 'technician.deactivate',
      kind: 'public',
      make: async (c, w) => {
        const technician = await w.invite(c.a);
        return {
          method: 'POST',
          path: `/technicians/${technician.id}/deactivate`,
          body: { expected_version: technician.version, reason_code: 'FIXTURE_REASON' },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'administrator of A', who: c.a.admin, status: 200 }],
          deny: adminDeny(c, true),
          writes: true,
        };
      },
    },
    // ---- public side: technician self -------------------------------------------------------
    {
      operationId: 'createTechnicianProfile',
      permission: 'technician.self.profile.create',
      kind: 'public',
      make: async (c, w) => {
        const technician = await w.invite(c.a);
        const person = await w.member(c.a.id, 'technician');
        return {
          method: 'POST',
          path: `/technicians/${technician.id}/profile`,
          body: { expected_version: technician.version },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'a technician of A', who: person, status: 200 }],
          deny: selfDeny(c),
          // the slot is claimed once: the next technician of the company is refused
          afterAllow: [
            {
              label: 'self vs other (a second technician claims the claimed slot)',
              who: c.colleague,
              body: { expected_version: technician.version + 1 },
              status: 409,
              code: 'SUPPLY_PROFILE_NOT_CLAIMABLE',
            },
          ],
          writes: true,
        };
      },
    },
    {
      operationId: 'submitTechnicianProfile',
      permission: 'technician.self.profile.submit',
      kind: 'public',
      make: async (c, w) => {
        const person = await w.member(c.a.id, 'technician');
        const technician = await w.technicianAt(c.a, 'PROFILE_STARTED', { person });
        return {
          method: 'POST',
          path: `/technicians/${technician.id}/profile/submit`,
          body: { expected_version: technician.version },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'the claiming technician', who: person, status: 200 }],
          deny: [
            ...selfDeny(c),
            {
              label: 'self vs other (another technician of A)',
              who: c.colleague,
              status: 403,
              code: 'SUPPLY_ACTOR_NOT_PERMITTED',
            },
          ],
          writes: true,
        };
      },
    },
    // ---- public side: the technician's own availability (FIX-SUP-006) -------------------------
    {
      operationId: 'getMyAvailability',
      permission: 'technician.self.availability.read',
      kind: 'public',
      make: async (c, w) => {
        const person = await w.member(c.a.id, 'technician');
        const technician = await w.technicianAt(c.a, 'PROFILE_STARTED', { person });
        return {
          method: 'GET',
          path: `/technicians/${technician.id}/my-availability`,
          ids: { technicians: [technician.id] },
          allow: [{ label: 'the technician (own record)', who: person, status: 200 }],
          deny: ownAvailabilityDeny(c),
          writes: false,
        };
      },
    },
    {
      operationId: 'setMyAvailability',
      permission: 'technician.self.availability.set',
      kind: 'public',
      make: async (c, w) => {
        const person = await w.member(c.a.id, 'technician');
        const technician = await w.technicianAt(c.a, 'PROFILE_STARTED', { person });
        return {
          method: 'POST',
          path: `/technicians/${technician.id}/my-availability`,
          body: {
            expected_version: technician.version,
            windows: [{ starts_at: '2026-12-01T14:00:00Z', ends_at: '2026-12-01T18:00:00Z' }],
          },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'the technician (own record)', who: person, status: 200 }],
          deny: [
            ...ownAvailabilityDeny(c),
            // the person's Identity account suspended; the Supply states of the record (SUSPENDED
            // open, REJECTED and INACTIVE closed, review m1) are the dedicated test below
            {
              label: 'the technician, Identity account suspended',
              who: person,
              suspended: true,
              ...FORBIDDEN,
            },
          ],
          writes: true,
        };
      },
    },
    // ---- public side: the technician's own credential status (FIX-TECH-014) --------------------
    {
      operationId: 'getMyCredentialStatus',
      permission: 'technician.self.credentials.read',
      kind: 'public',
      make: async (c, w) => {
        const person = await w.member(c.a.id, 'technician');
        const technician = await w.technicianAt(c.a, 'PROFILE_STARTED', { person });
        return {
          method: 'GET',
          path: `/technicians/${technician.id}/my-credential-status`,
          ids: { technicians: [technician.id] },
          allow: [{ label: 'the technician (own record)', who: person, status: 200 }],
          // the same refusals as the own-availability routes: a colleague of the same company holds
          // the key and not the record; an administrator and staff hold no self key
          deny: ownAvailabilityDeny(c),
          writes: false,
        };
      },
    },
    // ---- public side: credentials -----------------------------------------------------------
    {
      operationId: 'getCredential',
      permission: 'credential.read',
      kind: 'public',
      make: async (c, w) => {
        const credential = await w.credential(c.a, null);
        return {
          method: 'GET',
          path: `/credentials/${credential.id}`,
          ids: { credentials: [credential.id], contractors: [c.a.id] },
          allow: [
            { label: 'administrator of A', who: c.a.admin, status: 200 },
            { label: 'staff', who: c.staff, status: 200 },
          ],
          deny: adminDeny(c, false),
          writes: false,
        };
      },
    },
    {
      operationId: 'requestCredentialEvidenceUpload',
      permission: 'credential.evidence.upload',
      kind: 'public',
      make: async (c, w) => {
        const credential = await w.credential(c.a, null);
        return {
          method: 'POST',
          path: `/credentials/${credential.id}/evidence-uploads`,
          body: { content_type: 'application/pdf', size_bytes: 100 },
          ids: { credentials: [credential.id] },
          allow: [{ label: 'administrator of A', who: c.a.admin, status: 201 }],
          deny: adminDeny(c, true),
          writes: true,
        };
      },
    },
    {
      operationId: 'confirmCredentialEvidenceUpload',
      permission: 'credential.evidence.upload',
      kind: 'public',
      make: async (c, w) => {
        const credential = await w.credential(c.a, null);
        const { evidenceId } = await w.evidence(c.a, credential.id, { confirm: false });
        return {
          method: 'POST',
          path: `/credentials/${credential.id}/evidence-uploads/${evidenceId}/confirm`,
          ids: { credentials: [credential.id] },
          allow: [{ label: 'administrator of A', who: c.a.admin, status: 200 }],
          deny: adminDeny(c, true),
          writes: true,
        };
      },
    },
    // ---- staff routes -----------------------------------------------------------------------
    // FIX-SUP-006 review m2 (OD-W4-11 A): the staff fallback write of a technician's availability
    {
      operationId: 'overrideTechnicianAvailability',
      permission: 'technician.availability.override',
      kind: 'staff',
      make: async (c, w) => {
        const technician = await w.invite(c.a);
        return {
          method: 'POST',
          path: `/manage/technicians/${technician.id}/availability`,
          body: {
            expected_version: technician.version,
            windows: [],
            reason_code: 'TECHNICIAN_REQUEST',
          },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'staff', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: true,
        };
      },
    },
    // FIX-SUP-006: reference data and the post-review skill change
    {
      operationId: 'listTradesWithSkills',
      permission: 'trade.manage',
      kind: 'staff',
      make: async (c, w) => {
        // something to list, created through the real route
        const made = await w.post(c.staff, 'createTrade', '/manage/trades', {
          trade_code: fixtureCode('LISTED'),
        });
        if (made.status !== 201) throw new Error(`createTrade answered ${String(made.status)}`);
        return {
          method: 'GET',
          path: '/manage/trades',
          ids: {},
          allow: [{ label: 'staff', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: false,
        };
      },
    },
    {
      operationId: 'createTrade',
      permission: 'trade.manage',
      kind: 'staff',
      make: (c) =>
        Promise.resolve({
          method: 'POST',
          path: '/manage/trades',
          body: { trade_code: fixtureCode('TRADE') },
          ids: {},
          allow: [{ label: 'staff, signed in within 15 minutes', who: c.staff, status: 201 }],
          deny: powerDeny(c),
          writes: false,
          created: tradeCount,
        }),
    },
    {
      operationId: 'createSkill',
      permission: 'trade.manage',
      kind: 'staff',
      make: async (c, w) => {
        const trade = await w.post(c.staff, 'createTrade', '/manage/trades', {
          trade_code: fixtureCode('SKILLED'),
        });
        if (trade.status !== 201) throw new Error(`createTrade answered ${String(trade.status)}`);
        return {
          method: 'POST',
          path: `/manage/trades/${String(trade.data.id)}/skills`,
          body: { skill_code: 'FIXTURE_SERVICE' },
          ids: {},
          allow: [{ label: 'staff, signed in within 15 minutes', who: c.staff, status: 201 }],
          deny: powerDeny(c),
          writes: false,
          created: skillCount,
        };
      },
    },
    // FIX-SUP-007: retirement (power actions with a reason) and the reviewer's reads
    {
      operationId: 'retireTrade',
      permission: 'trade.manage',
      kind: 'staff',
      make: async (c, w) => {
        const trade = await w.post(c.staff, 'createTrade', '/manage/trades', {
          trade_code: fixtureCode('RETIRED'),
        });
        if (trade.status !== 201) throw new Error(`createTrade answered ${String(trade.status)}`);
        return {
          method: 'POST',
          path: `/manage/trades/${String(trade.data.id)}/retire`,
          body: { reason_code: 'FIXTURE_MISTYPED' },
          ids: {},
          allow: [{ label: 'staff, signed in within 15 minutes', who: c.staff, status: 200 }],
          deny: powerDeny(c),
          writes: false,
          created: retiredCount,
        };
      },
    },
    {
      operationId: 'retireSkill',
      permission: 'trade.manage',
      kind: 'staff',
      make: async (c, w) => {
        const trade = await w.post(c.staff, 'createTrade', '/manage/trades', {
          trade_code: fixtureCode('HOLDS'),
        });
        if (trade.status !== 201) throw new Error(`createTrade answered ${String(trade.status)}`);
        const skill = await w.post(
          c.staff,
          'createSkill',
          `/manage/trades/${String(trade.data.id)}/skills`,
          { skill_code: 'FIXTURE_SERVICE' },
        );
        if (skill.status !== 201) throw new Error(`createSkill answered ${String(skill.status)}`);
        return {
          method: 'POST',
          path: `/manage/skills/${String(skill.data.id)}/retire`,
          body: { reason_code: 'FIXTURE_OBSOLETE' },
          ids: {},
          allow: [{ label: 'staff, signed in within 15 minutes', who: c.staff, status: 200 }],
          deny: powerDeny(c),
          writes: false,
          created: retiredCount,
        };
      },
    },
    {
      operationId: 'listTechnicianActivationReview',
      permission: 'credential.review.read',
      kind: 'staff',
      make: async (c, w) => {
        await w.technicianAt(c.a, 'REVIEW');
        return {
          method: 'GET',
          path: '/manage/technician-activation-reviews?status=REVIEW',
          ids: {},
          allow: [{ label: 'staff', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: false,
        };
      },
    },
    {
      operationId: 'getCredentialEvidence',
      permission: 'credential.review.read',
      kind: 'staff',
      make: async (c, w) => {
        const technician = await w.invite(c.a);
        const credential = await w.credential(c.a, technician.id);
        await w.evidence(c.a, credential.id);
        return {
          method: 'GET',
          path: `/manage/credentials/${credential.id}/evidence`,
          // a denial writes no audit row on the credential: the fingerprint counts them
          ids: { credentials: [credential.id] },
          allow: [{ label: 'staff', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: false,
        };
      },
    },
    {
      operationId: 'reviseTechnicianSkills',
      permission: 'technician.skills.revise',
      kind: 'staff',
      make: async (c, w) => {
        const technician = await w.technicianAt(c.a, 'REVIEW');
        return {
          method: 'POST',
          path: `/manage/technicians/${technician.id}/skills`,
          body: {
            expected_version: technician.version,
            skill_ids: [],
            reason_code: 'FIXTURE_REASON',
          },
          ids: { technicians: [technician.id] },
          allow: [
            {
              label: 'staff independent of A, signed in within 15 minutes',
              who: c.staff,
              status: 200,
            },
          ],
          deny: powerDeny(c),
          writes: true,
        };
      },
    },
    {
      operationId: 'createContractor',
      permission: 'contractor.create',
      kind: 'staff',
      make: (c) =>
        Promise.resolve({
          method: 'POST',
          path: '/manage/contractors',
          body: { legal_name: 'Fixture Plumbing LLC' },
          ids: {},
          // Allowed for a staff member of the technician's own company too, with a caller-chosen
          // provider reference: harmless today because eligibility reads no background check. When
          // OD-W3-04 / FD-08 makes a check an eligibility input this must gain an independence
          // check or a provider-side binding of the reference to the subject (plan hand-off H-2).
          allow: [{ label: 'staff', who: c.staff, status: 201 }],
          deny: staffDeny(c),
          writes: false,
        }),
    },
    {
      operationId: 'confirmOnboardingStep',
      permission: 'technician.step.confirm',
      kind: 'staff',
      make: async (c, w) => {
        const technician = await w.technicianAt(c.a, 'IDENTITY_PENDING');
        return {
          method: 'POST',
          path: `/manage/technicians/${technician.id}/steps/identity/confirm`,
          body: { expected_version: technician.version },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'staff', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: true,
        };
      },
    },
    {
      operationId: 'confirmPaymentReadiness',
      permission: 'technician.payment-readiness.confirm',
      kind: 'staff',
      make: async (c, w) => {
        const technician = await w.technicianAt(c.a, 'PAYMENT_PENDING');
        return {
          method: 'POST',
          path: `/manage/technicians/${technician.id}/payment-readiness/confirm`,
          body: {
            expected_version: technician.version,
            reason_code: 'PAYEE_DETAILS_VERIFIED',
          },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'staff', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: true,
        };
      },
    },
    {
      operationId: 'approveTechnician',
      permission: 'technician.approve',
      kind: 'staff',
      make: async (c, w) => {
        const technician = await w.technicianAt(c.a, 'REVIEW');
        return {
          method: 'POST',
          path: `/manage/technicians/${technician.id}/approve`,
          body: { expected_version: technician.version },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'staff independent of A', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: true,
        };
      },
    },
    {
      operationId: 'rejectTechnician',
      permission: 'technician.reject',
      kind: 'staff',
      make: async (c, w) => {
        const technician = await w.technicianAt(c.a, 'REVIEW');
        return {
          method: 'POST',
          path: `/manage/technicians/${technician.id}/reject`,
          body: { expected_version: technician.version, reason_code: 'REQUIREMENTS_NOT_MET' },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'staff independent of A', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: true,
        };
      },
    },
    {
      operationId: 'activateTechnician',
      permission: 'technician.activate',
      kind: 'staff',
      make: async (c, w) => {
        const technician = await w.technicianAt(c.a, 'APPROVED');
        await w.makeActivatable(c.a, technician.id);
        return {
          method: 'POST',
          path: `/manage/technicians/${technician.id}/activate`,
          body: { expected_version: technician.version },
          ids: { technicians: [technician.id], contractors: [c.a.id] },
          allow: [
            { label: 'staff independent of A (eligible technician)', who: c.staff, status: 200 },
          ],
          deny: staffDeny(c),
          writes: true,
        };
      },
    },
    {
      operationId: 'suspendTechnician',
      permission: 'technician.suspend',
      kind: 'staff',
      make: async (c, w) => {
        const technician = await w.technicianAt(c.a, 'APPROVED');
        return {
          method: 'POST',
          path: `/manage/technicians/${technician.id}/suspend`,
          body: { expected_version: technician.version, reason_code: 'CREDENTIAL_EXPIRED' },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'staff', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: true,
        };
      },
    },
    {
      operationId: 'recordBackgroundCheck',
      permission: 'background-check.record',
      kind: 'staff',
      make: async (c, w) => {
        const technician = await w.invite(c.a);
        w.api.supply.control.backgroundChecks['fixture-provider/ref-1'] = {
          outcomeCode: 'FIXTURE_CLEAR',
          occurredAt: new Date(),
        };
        return {
          method: 'POST',
          path: `/manage/technicians/${technician.id}/background-checks`,
          body: { provider_key: 'fixture-provider', provider_reference: 'ref-1' },
          ids: { technicians: [technician.id] },
          allow: [{ label: 'staff', who: c.staff, status: 201 }],
          deny: staffDeny(c),
          writes: false,
        };
      },
    },
    {
      operationId: 'startCredentialVerification',
      permission: 'credential.verify',
      kind: 'staff',
      make: async (c, w) => {
        const credential = await w.credential(c.a, null);
        return {
          method: 'POST',
          path: `/manage/credentials/${credential.id}/start-verification`,
          body: { expected_version: credential.version },
          ids: { credentials: [credential.id] },
          allow: [{ label: 'staff', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: true,
        };
      },
    },
    {
      operationId: 'verifyCredential',
      permission: 'credential.verify',
      kind: 'staff',
      make: async (c, w) => {
        const credential = await w.verifyingCredential(c.a, null);
        return {
          method: 'POST',
          path: `/manage/credentials/${credential.id}/verify`,
          body: { expected_version: credential.version },
          ids: { credentials: [credential.id] },
          allow: [{ label: 'staff independent of A', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: true,
        };
      },
    },
    {
      operationId: 'rejectCredential',
      permission: 'credential.reject',
      kind: 'staff',
      make: async (c, w) => {
        const credential = await w.verifyingCredential(c.a, null);
        return {
          method: 'POST',
          path: `/manage/credentials/${credential.id}/reject`,
          body: { expected_version: credential.version, reason_code: 'DOCUMENT_UNREADABLE' },
          ids: { credentials: [credential.id] },
          allow: [{ label: 'staff independent of A', who: c.staff, status: 200 }],
          deny: staffDeny(c),
          writes: true,
        };
      },
    },
  ];

  test('the matrix covers exactly the Supply routes of the route table (49: 33 public-side, 16 staff)', () => {
    const table = apiRoutes(
      { service_name: 'fixora-api', service_version: 'supply-matrix', environment: 'development' },
      { checks: [], checkTimeoutMs: 100, draining: () => false },
      stubApiDomains(),
    );
    const keys = new Set(SUPPLY_PERMISSIONS.map((declared) => declared.permission.key));
    // FIX-CON-009: the job report is keyed by a Supply permission (contractor.job-report.read) but is
    // composed outside the Supply module over three owners; its allow and deny cases are its own
    // suite's (contractor-job-report.integration.test.ts), so it is set aside here, by name, once
    const report = table.filter((route) => route.operationId === 'getContractorJobReport');
    expect(report.map((route) => route.access?.permission.key)).toEqual([
      'contractor.job-report.read',
    ]);
    const supply = table.filter(
      (route) =>
        keys.has(route.access?.permission.key ?? '') &&
        route.operationId !== 'getContractorJobReport',
    );
    expect(supply.map((route) => route.operationId).sort()).toEqual(
      rows.map((row) => row.operationId).sort(),
    );
    // FIX-SUP-006: 41 to 48; FIX-TECH-014: 49 (getMyCredentialStatus); FIX-SUP-007: 53 (retireTrade,
    // retireSkill, listTechnicianActivationReview, getCredentialEvidence)
    expect(supply).toHaveLength(53);
    // both directions: what the Supply module emits (not what SUPPLY_PERMISSIONS lists) is in the
    // matrix, and every key an emitted route uses is in SUPPLY_PERMISSIONS
    const emitted = supplyRoutes({
      application: { commands: {}, queries: {} } as unknown as SupplyApplication,
      regionExists: () => Promise.resolve(true),
      listServiceRegions: () => Promise.resolve([]),
      serviceAreaTimeZones: () => Promise.resolve({ timeZone: null, timeZones: [] }),
    });
    expect(emitted.map((route) => route.operationId).sort()).toEqual(
      rows.map((row) => row.operationId).sort(),
    );
    for (const route of emitted) {
      expect(keys.has(route.access?.permission.key ?? ''), route.operationId).toBe(true);
    }
    expect(rows.filter((row) => row.kind === 'staff')).toHaveLength(20);
    expect(rows.filter((row) => row.kind === 'public')).toHaveLength(33);
    for (const route of supply) {
      const row = rows.find((candidate) => candidate.operationId === route.operationId);
      expect(row?.permission, route.operationId).toBe(route.access?.permission.key);
      // a staff decision is mounted under /manage and an administrator key is not
      expect(route.path.includes('/manage/'), route.operationId).toBe(row?.kind === 'staff');
      // a public-side route resolves the organization from the resource it names
      expect(typeof route.access?.organization, route.operationId).toBe(
        row?.kind === 'public' ? 'function' : 'undefined',
      );
    }
  });

  test.each(rows.map((row) => [row.operationId, row] as const))(
    '%s: every deny writes nothing, then the allow succeeds',
    async (_name, row) => {
      const planned = await row.make(cast, world);
      const attempt = (who: Person | undefined, body: unknown = planned.body) =>
        world.call(who, planned.method, row.operationId, planned.path, body);
      const before = await world.fingerprint(planned.ids);
      const globalBefore =
        row.operationId === 'createContractor'
          ? await contractorCount()
          : ((await planned.created?.()) ?? '');
      for (const denied of planned.deny) {
        if (denied.suspended === true && denied.who !== undefined) {
          await world.sql("UPDATE identity.users SET status = 'SUSPENDED' WHERE id = $1", [
            denied.who.userId,
          ]);
        }
        executed.deny += 1;
        let response;
        try {
          response = await attempt(denied.who);
        } finally {
          if (denied.suspended === true && denied.who !== undefined) {
            await world.sql("UPDATE identity.users SET status = 'ACTIVE' WHERE id = $1", [
              denied.who.userId,
            ]);
          }
        }
        expect(
          [denied.label, response.status, response.code ?? null],
          `${row.operationId} deny: ${denied.label}`,
        ).toEqual([denied.label, denied.status, denied.code ?? null]);
      }
      expect(await world.fingerprint(planned.ids), `${row.operationId}: a denial wrote`).toEqual(
        before,
      );
      if (row.operationId === 'createContractor')
        expect(await contractorCount()).toBe(globalBefore);
      if (planned.created !== undefined) {
        expect(await planned.created(), `${row.operationId}: a denial created a row`).toBe(
          globalBefore,
        );
      }
      for (const allowed of planned.allow) {
        executed.allow += 1;
        const response = await attempt(allowed.who);
        expect(
          [allowed.label, response.status, response.code ?? null],
          `${row.operationId} allow: ${allowed.label}`,
        ).toEqual([allowed.label, allowed.status, null]);
        if (planned.method === 'GET') expect(Object.keys(response.data).length).toBeGreaterThan(0);
        else break;
      }
      if (planned.writes) {
        expect(
          await world.fingerprint(planned.ids),
          `${row.operationId}: the allowed call wrote nothing`,
        ).not.toEqual(before);
      }
      if (planned.created !== undefined) {
        expect(
          await planned.created(),
          `${row.operationId}: the allowed call created nothing`,
        ).not.toBe(globalBefore);
      }
      for (const denied of planned.afterAllow ?? []) {
        executed.deny += 1;
        const response = await attempt(denied.who, denied.body ?? planned.body);
        expect([denied.label, response.status, response.code ?? null]).toEqual([
          denied.label,
          denied.status,
          denied.code ?? null,
        ]);
      }
    },
  );

  test('the size of the matrix is pinned', () => {
    // 48 routes; the counts change only with a row, a person or a case added or removed on purpose
    // FIX-SUP-006: 58 to 64 allows, 303 to 367 denials (seven rows; review m2 retired the administrator
    // write, which now allows no one, and m3 added staff to the two self rows)
    // FIX-TECH-014: one row, one allow and nine denials (the own-availability refusals)
    // FIX-SUP-007: four rows, four allows, 34 denials (two power actions of nine, two staff reads of eight)
    expect(executed).toEqual({ allow: 69, deny: 410 });
  });

  test('an unknown id answers 403 like a foreign organization, on every public-side route, and the H-3 attack is decided on the resource', async () => {
    const stranger = cast.a.admin;
    const unknown = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
    const technician = await world.invite(cast.b);
    for (const row of rows.filter((candidate) => candidate.kind === 'public')) {
      const planned = await row.make(cast, world);
      const path = planned.path
        .replace(/\/(contractors|technicians|credentials)\/[0-9a-f-]{36}/, `/$1/${unknown}`)
        .replace(/\/evidence-uploads\/[0-9a-f-]{36}/, `/evidence-uploads/${unknown}`);
      const response = await world.call(
        stranger,
        planned.method,
        row.operationId,
        path,
        planned.body,
      );
      expect([row.operationId, response.status, response.code]).toEqual([
        row.operationId,
        403,
        'AUTH_FORBIDDEN',
      ]);
    }
    // the administrator of A names A in the body and the query against B's technician
    const attackSeen = a().authorizer.requests.length;
    const attack = await world.post(
      cast.a.admin,
      'assignTechnicianSkills',
      `/technicians/${technician.id}/skills?contractor_id=${cast.a.id}`,
      {
        expected_version: technician.version,
        skill_ids: [],
        contractor_id: cast.a.id,
        organization_id: cast.a.id,
      },
    );
    expect([attack.status, attack.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const asked = a()
      .authorizer.requests.slice(attackSeen)
      .filter((request) => request.permission.key === 'technician.skills.set');
    expect(asked.map((request) => request.organizationId)).toEqual([cast.b.id]);
  });

  test('a staff member holds the administrator keys through platform scope and is not refused on another organization', async () => {
    const technician = await world.invite(cast.b);
    const read = await world.get(cast.staff, 'getTechnician', `/technicians/${technician.id}`);
    expect(read.status).toBe(200);
  });

  test('founder round 33 addition: an operations agent reads technicians and their eligibility in any company through platform scope (R17 (b)), and writes nothing', async () => {
    const agent = await world.user();
    await world.sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'ops_agent'",
      [agent.userId],
    );
    const technician = await world.invite(cast.b);
    const list = await world.get(agent, 'listTechnicians', `/contractors/${cast.b.id}/technicians`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const read = await world.get(agent, 'getTechnician', `/technicians/${technician.id}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const eligibility = await world.get(
      agent,
      'getTechnicianEligibility',
      `/technicians/${technician.id}/eligibility`,
    );
    expect(eligibility.status, JSON.stringify(eligibility.body)).toBe(200);
    // reads only: the company's profile write and the technician invitation are refused
    const profile = await world.post(
      agent,
      'updateContractorProfile',
      `/contractors/${cast.b.id}/profile`,
      { legal_name: 'Renamed', expected_version: 1 },
    );
    expect([profile.status, profile.code]).toEqual([403, 'AUTH_FORBIDDEN']);
  });

  test('listTechnicians returns only its own technicians and a foreign cursor yields nothing (FIX-CON-003)', async () => {
    // B's first, so a cursor that lost its contractor scope would still return all of A's rows
    const foreign = await world.invite(cast.b);
    const own = await world.invite(cast.a);
    const list = await world.get(
      cast.a.admin,
      'listTechnicians',
      `/contractors/${cast.a.id}/technicians`,
    );
    expect(list.status).toBe(200);
    const ids = (list.data.technicians as { id: string; contractor_id: string }[]).map((t) => t.id);
    // the list is in id order and A holds more than one page of 50 once every matrix row has run
    // (FIX-TECH-014 added a row), so `own` is proved present by the paging below, not on page one
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).not.toContain(foreign.id);
    for (const t of list.data.technicians as { contractor_id: string }[]) {
      expect(t.contractor_id).toBe(cast.a.id);
    }
    // B's technician id as the cursor reads nothing of A or B
    const stray = await world.get(
      cast.a.admin,
      'listTechnicians',
      `/contractors/${cast.a.id}/technicians?after=${foreign.id}`,
    );
    expect([stray.status, stray.data.technicians]).toEqual([200, []]);
    // paging: one at a time, no overlap, ends with a null cursor
    const seen: string[] = [];
    let after: string | null = null;
    for (let page = 0; page < 500; page += 1) {
      const next = await world.get(
        cast.a.admin,
        'listTechnicians',
        `/contractors/${cast.a.id}/technicians?limit=1${after === null ? '' : `&after=${after}`}`,
      );
      for (const t of next.data.technicians as { id: string; contractor_id: string }[]) {
        seen.push(t.id);
        // every page holds company A's rows only (review m1 of FIX-TECH-014)
        expect(t.contractor_id).toBe(cast.a.id);
      }
      after = next.data.next_after as string | null;
      if (after === null) break;
    }
    expect(after).toBeNull();
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toContain(own.id);
    expect(seen).not.toContain(foreign.id);
    const bad = await world.get(
      cast.a.admin,
      'listTechnicians',
      `/contractors/${cast.a.id}/technicians?limit=0`,
    );
    expect(bad.status).toBe(400);
    for (const query of ['limit=51', 'after=not-a-uuid']) {
      const refused = await world.get(
        cast.a.admin,
        'listTechnicians',
        `/contractors/${cast.a.id}/technicians?${query}`,
      );
      expect([query, refused.status]).toEqual([query, 400]);
    }
  });

  test('listContractorCredentials lists only the company-held credentials of that company and nothing restricted (FIX-CON-005)', async () => {
    // B's first, and a technician-held one of A, so a lost filter would show in the answer
    const foreign = await world.credential(cast.b, null, 'FIXTURE_FOREIGN');
    const technician = await world.invite(cast.a);
    const held = await world.credential(cast.a, technician.id, 'FIXTURE_TECH_HELD');
    const own = await world.credential(cast.a, null, 'FIXTURE_OWN');
    const list = await world.get(
      cast.a.admin,
      'listContractorCredentials',
      `/contractors/${cast.a.id}/credentials`,
    );
    expect(list.status).toBe(200);
    expect(list.data.contractor_id).toBe(cast.a.id);
    const rowsOf = list.data.credentials as {
      id: string;
      contractor_id: string;
      technician_id: unknown;
    }[];
    const ids = rowsOf.map((row) => row.id);
    expect(ids).toContain(own.id);
    expect(ids).not.toContain(foreign.id);
    expect(ids).not.toContain(held.id);
    for (const row of rowsOf) {
      expect([row.contractor_id, row.technician_id]).toEqual([cast.a.id, null]);
    }
    // the answer carries the status words and nothing restricted
    expect(Object.keys(rowsOf[0] ?? {}).sort()).toEqual([
      'contractor_id',
      'credential_code',
      'decision_reason_code',
      'expires_at',
      'id',
      'kind',
      'status',
      'technician_id',
      'version',
    ]);
    // a company with none answers an empty list, not a refusal
    const none = await world.company();
    const empty = await world.get(
      none.admin,
      'listContractorCredentials',
      `/contractors/${none.id}/credentials`,
    );
    expect([empty.status, empty.data.credentials]).toEqual([200, []]);
  });

  test('the company profile saves, survives a read, and a stale version or a blank name changes nothing (FIX-CON-002)', async () => {
    const company = await world.company();
    const path = `/contractors/${company.id}/profile`;
    const read = () => world.get(company.admin, 'getContractor', `/contractors/${company.id}`);
    const first = await read();
    const version = first.data.version as number;
    const saved = await world.post(company.admin, 'updateContractorProfile', path, {
      expected_version: version,
      legal_name: '  Fixture Renamed LLC  ',
    });
    expect([saved.status, saved.data.legal_name, saved.data.version]).toEqual([
      200,
      'Fixture Renamed LLC',
      version + 1,
    ]);
    expect((await read()).data).toMatchObject({
      legal_name: 'Fixture Renamed LLC',
      version: version + 1,
    });
    // the stale version is refused and changes nothing
    const stale = await world.post(company.admin, 'updateContractorProfile', path, {
      expected_version: version,
      legal_name: 'Fixture Stale LLC',
    });
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
    // the same name is a no-op: no version bump
    const same = await world.post(company.admin, 'updateContractorProfile', path, {
      expected_version: version + 1,
      legal_name: 'Fixture Renamed LLC',
    });
    expect([same.status, same.data.version]).toEqual([200, version + 1]);
    // blank, over-long, unknown field: refused 400 and nothing written
    for (const body of [
      { expected_version: version + 1, legal_name: '   ' },
      { expected_version: version + 1, legal_name: 'x'.repeat(201) },
      { expected_version: version + 1, legal_name: 'Fixture LLC', display_name: 'nope' },
      { expected_version: version + 1 },
    ]) {
      const refused = await world.post(company.admin, 'updateContractorProfile', path, body);
      expect([JSON.stringify(body).slice(0, 40), refused.status]).toEqual([
        JSON.stringify(body).slice(0, 40),
        400,
      ]);
    }
    expect((await read()).data).toMatchObject({
      legal_name: 'Fixture Renamed LLC',
      version: version + 1,
    });
    // staff hold contractor.update through platform scope (R17 (b), as the 0032 administrator keys):
    // the intended design today; the staff-factor exposure of public routes is FIX-SEC-004 H-S1
    const byStaff = await world.post(cast.staff, 'updateContractorProfile', path, {
      expected_version: version + 1,
      legal_name: 'Fixture Staff Corrected LLC',
    });
    expect([byStaff.status, byStaff.data.version]).toEqual([200, version + 2]);
    // a foreign administrator cannot rename this company, even naming it as its own in the body
    const foreign = await world.post(cast.b.admin, 'updateContractorProfile', path, {
      expected_version: version + 2,
      legal_name: 'Fixture Takeover LLC',
      organization_id: cast.b.id,
    });
    expect([foreign.status, foreign.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect((await read()).data.legal_name).toBe('Fixture Staff Corrected LLC');
  });

  test('the agreement fails closed: with no active version nothing can be accepted and nothing is written (FIX-CON-002, OD-W3-01)', async () => {
    const company = await world.company();
    const path = `/contractors/${company.id}/agreement`;
    const before = await world.fingerprint({ contractors: [company.id] });
    const status = await world.get(company.admin, 'getContractorAgreement', path);
    expect(status.data).toEqual({
      contractor_id: company.id,
      status: 'NOT_AVAILABLE',
      active_version_label: null,
      acceptance: null,
    });
    // a label the client invents is no more acceptable than none: there is no active version
    for (const label of ['FIXTURE-VERSION-1', 'v1']) {
      const refused = await world.post(
        company.admin,
        'acceptContractorAgreement',
        `${path}/acceptance`,
        { version_label: label },
      );
      expect([label, refused.status, refused.code]).toEqual([
        label,
        422,
        'SUPPLY_AGREEMENT_NOT_AVAILABLE',
      ]);
    }
    expect(await world.fingerprint({ contractors: [company.id] })).toEqual(before);
    // a malformed label is a bad request, not an acceptance
    const malformed = await world.post(
      company.admin,
      'acceptContractorAgreement',
      `${path}/acceptance`,
      { version_label: 'not a label!' },
    );
    expect(malformed.status).toBe(400);
  });

  test('an acceptance names its version, is the administrator, is idempotent and is history when the version moves (FIX-CON-002)', async () => {
    const company = await world.company();
    const path = `/contractors/${company.id}/agreement`;
    const control = world.api.supply.control;
    control.agreement = 'FIXTURE-VERSION-1';
    const pending = await world.get(company.admin, 'getContractorAgreement', path);
    expect(pending.data).toMatchObject({
      status: 'PENDING',
      active_version_label: 'FIXTURE-VERSION-1',
      acceptance: null,
    });
    // a label that is not the active one is stale
    const stale = await world.post(
      company.admin,
      'acceptContractorAgreement',
      `${path}/acceptance`,
      {
        version_label: 'FIXTURE-VERSION-0',
      },
    );
    expect([stale.status, stale.code]).toEqual([409, 'SUPPLY_AGREEMENT_VERSION_STALE']);
    // staff cannot accept on a company's behalf, even with a version active
    const staff = await world.post(cast.staff, 'acceptContractorAgreement', `${path}/acceptance`, {
      version_label: 'FIXTURE-VERSION-1',
    });
    expect([staff.status, staff.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const accepted = await world.post(
      company.admin,
      'acceptContractorAgreement',
      `${path}/acceptance`,
      { version_label: 'FIXTURE-VERSION-1' },
    );
    expect(accepted.status).toBe(201);
    expect(accepted.data).toMatchObject({
      status: 'ACCEPTED',
      active_version_label: 'FIXTURE-VERSION-1',
      acceptance: { version_label: 'FIXTURE-VERSION-1' },
    });
    const stored = await world.sql<{ accepted_by_user_id: string; accepted_at: string }>(
      'SELECT accepted_by_user_id, accepted_at::text FROM supply.contractor_agreement_acceptances WHERE contractor_id = $1',
      [company.id],
    );
    expect(stored.map((row) => row.accepted_by_user_id)).toEqual([company.admin.userId]);
    // a second acceptance of the same version keeps the first record
    const again = await world.post(
      company.admin,
      'acceptContractorAgreement',
      `${path}/acceptance`,
      {
        version_label: 'FIXTURE-VERSION-1',
      },
    );
    expect(again.status).toBe(200);
    expect(again.data.acceptance).toEqual((accepted.data as { acceptance: unknown }).acceptance);
    expect(
      await world.sql(
        'SELECT 1 FROM supply.contractor_agreement_acceptances WHERE contractor_id = $1',
        [company.id],
      ),
    ).toHaveLength(1);
    // the technician reads the status (contractor.read) but cannot accept
    expect((await world.get(company.tech, 'getContractorAgreement', path)).data.status).toBe(
      'ACCEPTED',
    );
    const tech = await world.post(company.tech, 'acceptContractorAgreement', `${path}/acceptance`, {
      version_label: 'FIXTURE-VERSION-1',
    });
    expect(tech.status).toBe(403);
    // a new active version is pending again; the earlier acceptance stays as history
    control.agreement = 'FIXTURE-VERSION-2';
    const moved = await world.get(company.admin, 'getContractorAgreement', path);
    expect(moved.data).toMatchObject({
      status: 'PENDING',
      active_version_label: 'FIXTURE-VERSION-2',
      acceptance: { version_label: 'FIXTURE-VERSION-1' },
    });
    // a malformed source is none: fail closed
    control.agreement = 'not a label!';
    expect((await world.get(company.admin, 'getContractorAgreement', path)).data.status).toBe(
      'NOT_AVAILABLE',
    );
    // append only
    await expect(
      world.sql(
        "UPDATE supply.contractor_agreement_acceptances SET version_label = 'X' WHERE contractor_id = $1",
        [company.id],
      ),
    ).rejects.toThrow();
  });
  test('getServiceZoneOptions answers the regions and ZIP lists Home Intelligence holds and the trades Supply holds, and invents none (FIX-CON-007)', async () => {
    const control = world.api.supply.control;
    const url = `/contractors/${cast.a.id}/service-zone-options`;
    control.regionOptions = [];
    // the trades are exactly the rows Supply holds: none is seeded, and the ones in this database
    // were created by staff through createTrade (the FIX-SUP-006 rows of this suite); FIX-SUP-007:
    // the active ones only (the retireTrade row retired one)
    const held = await world.sql<{ id: string; trade_code: string }>(
      'SELECT id::text AS id, trade_code FROM supply.trades WHERE retired_at IS NULL ORDER BY trade_code',
    );
    const retired = await world.sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM supply.trades WHERE retired_at IS NOT NULL',
    );
    expect(Number(retired[0]?.n)).toBeGreaterThan(0);
    const empty = await world.get(cast.a.admin, 'getServiceZoneOptions', url);
    expect([empty.status, empty.data.regions, empty.data.trades]).toEqual([200, [], held]);
    const region = {
      id: randomUUID(),
      display_name: 'Fixture region',
      status: 'OPEN' as const,
      postal_codes: ['55501', '55502'],
    };
    control.regionOptions = [region];
    const listed = await world.get(cast.a.admin, 'getServiceZoneOptions', url);
    expect(listed.data.regions).toEqual([region]);
    expect(listed.data.trades).toEqual(held);
    // a failing geography read fails the request and answers no partial list
    control.regionLookupFails = true;
    const failed = await world.get(cast.a.admin, 'getServiceZoneOptions', url);
    control.regionLookupFails = false;
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(failed.data.regions).toBeUndefined();
  });
});
