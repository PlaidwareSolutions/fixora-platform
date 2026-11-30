import { randomUUID } from 'node:crypto';

import type { Database } from '@fixora/platform-database';

/**
 * Fixtures of the E2E Fulfillment composition (FIX-TECH-003; closes the FIX-TECH-002 hand-off F-1).
 * The routes under test are the REAL ones; what no route creates yet is seeded here by direct SQL in
 * the dedicated E2E database, the same seeding the Part B integration suite performs: a service
 * request and its homeowner availability windows, the technician's Supply rows (an active
 * technician, one skill, a service zone, availability, one verified credential) and one open offer
 * per technician on that request, each bound to its own admission. Test-only: under `test-support/`,
 * never part of a deployable. Codes and ids only; no founder value (the credential code is the
 * caller's opaque fixture code, the ZIP is the fixture zone's).
 */
export interface FulfillmentSeed {
  readonly contractorId: string;
  /** The provider subjects of the technician principals (each must be a registered account). */
  readonly subjects: readonly string[];
  /** A code the fixture technician compliance policy requires; each technician is given it, verified. */
  readonly credentialCode: string;
  readonly expiresInSeconds: number;
  /**
   * FIX-FUL-007: the homeowner who makes the request (a registered account's provider subject) and
   * the property it is for, so the household's real routes can read it; random ids by default.
   */
  readonly requesterSubject?: string;
  readonly propertyId?: string;
  /**
   * FIX-TECH-020: store with the request the service region whose coverage holds the fixture ZIP
   * (the region of the placeholder market, after `ensureFixtureZone`), as booking stores the
   * property's region; none by default.
   */
  readonly withRegion?: boolean;
  /**
   * FIX-SVC-008 Part B (lead rulings 5 and 6, way (a)): the request names this existing diagnostic
   * case instead of a random id, so the technician's equipment list reads the case as the brief
   * does. The case must be on the seeded property: `caseProperty` (the Diagnosis owner's own query)
   * answers the case's property, and any other answer is refused before anything is written.
   */
  readonly diagnosticCaseId?: string;
  readonly caseProperty?: (caseId: string) => Promise<string | undefined>;
}

export interface FulfillmentWorld {
  readonly request_id: string;
  readonly offers: readonly {
    readonly offer_id: string;
    readonly technician_id: string;
    readonly user_id: string;
  }[];
}

const TRADE = 'PLUMBING';
const ZIP = '99701';

/** FIX-SVC-008 Part B C-2: a case id is carried only when it is a case of the seeded property. */
async function checkedCase(seed: FulfillmentSeed): Promise<string | undefined> {
  const caseId = seed.diagnosticCaseId;
  if (caseId === undefined) return undefined;
  const property =
    seed.propertyId === undefined || seed.caseProperty === undefined
      ? undefined
      : await seed.caseProperty(caseId);
  if (property === undefined || property.toLowerCase() !== seed.propertyId?.toLowerCase()) {
    throw new TypeError('seedFulfillmentWorld: the diagnostic case is not on the seeded property');
  }
  return caseId;
}

export async function seedFulfillmentWorld(
  database: Database,
  seed: FulfillmentSeed,
): Promise<FulfillmentWorld> {
  // checked before the transaction opens: a refused case writes nothing
  const caseId = await checkedCase(seed);
  return database.transaction(async (tx) => {
    const one = async (
      text: string,
      params: readonly (string | number | null)[],
    ): Promise<{ readonly id: string; readonly user_id: string }> => {
      const row = (await tx.query(text, params)).rows[0] as
        { readonly id: string; readonly user_id: string } | undefined;
      if (row === undefined) throw new Error('the fixture statement returned no row');
      return row;
    };
    const trade = await one(
      `INSERT INTO supply.trades (trade_code) VALUES ($1)
         ON CONFLICT (trade_code) DO UPDATE SET trade_code = EXCLUDED.trade_code RETURNING id`,
      [TRADE],
    );
    const skill = await one(
      `INSERT INTO supply.skills (trade_id, skill_code) VALUES ($1, 'PLUMBING_GENERAL')
         ON CONFLICT ON CONSTRAINT skills_trade_skill_key DO UPDATE SET skill_code = EXCLUDED.skill_code
         RETURNING id`,
      [trade.id],
    );
    const requestId = randomUUID();
    const requesterUserId =
      seed.requesterSubject === undefined
        ? randomUUID()
        : (
            await one('SELECT user_id FROM identity.auth_identity_references WHERE subject = $1', [
              seed.requesterSubject,
            ])
          ).user_id;
    const regionId =
      seed.withRegion === true
        ? ((
            (
              await tx.query(
                'SELECT service_region_id FROM home.service_region_postal_codes WHERE postal_code = $1',
                [ZIP],
              )
            ).rows[0] as { service_region_id: string } | undefined
          )?.service_region_id ?? null)
        : null;
    if (seed.withRegion === true && regionId === null) {
      throw new Error('no service region covers the fixture ZIP: run ensureFixtureZone first');
    }
    await tx.query(
      `INSERT INTO fulfillment.service_requests
         (id, state, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code,
          postal_code, geography_scope, service_region_id)
       VALUES ($1, 'OFFERING', now(), $2, $3, $4, $5, $6, '{"geography":{}}'::jsonb, $7)`,
      [
        requestId,
        requesterUserId,
        seed.propertyId ?? randomUUID(),
        caseId ?? randomUUID(),
        TRADE,
        ZIP,
        regionId,
      ],
    );
    await tx.query(
      `INSERT INTO fulfillment.request_availability_windows (service_request_id, starts_at, ends_at)
       VALUES ($1, now() + interval '3 days', now() + interval '3 days 4 hours')`,
      [requestId],
    );
    await tx.query(
      `INSERT INTO supply.service_zones (contractor_id, technician_id, trade_id, postal_code)
       VALUES ($1, NULL, NULL, $2) ON CONFLICT DO NOTHING`,
      [seed.contractorId, ZIP],
    );
    const offers: { offer_id: string; technician_id: string; user_id: string }[] = [];
    for (const subject of seed.subjects) {
      const user = await one(
        'SELECT user_id FROM identity.auth_identity_references WHERE subject = $1',
        [subject],
      );
      const userId = user.user_id;
      await tx.query(
        'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [seed.contractorId, userId],
      );
      await tx.query(
        `INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id)
           SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = 'technician'`,
        [userId, seed.contractorId],
      );
      const tech = await one(
        `INSERT INTO supply.technicians (contractor_id, user_id, status) VALUES ($1, $2, 'ACTIVE') RETURNING id`,
        [seed.contractorId, userId],
      );
      const technicianId = tech.id;
      await tx.query(
        'INSERT INTO supply.technician_skills (technician_id, skill_id) VALUES ($1, $2)',
        [technicianId, skill.id],
      );
      await tx.query(
        `INSERT INTO supply.availability (technician_id, starts_at, ends_at)
         VALUES ($1, now() - interval '1 day', now() + interval '60 days')`,
        [technicianId],
      );
      await tx.query(
        `INSERT INTO supply.credentials
           (contractor_id, technician_id, kind, credential_code, status, submitted_at, expires_at,
            decided_at, decided_by_user_id)
         VALUES ($1, $2, 'OTHER', $3, 'VERIFIED', now() - interval '2 days', now() + interval '365 days',
                 now() - interval '1 day', $4)`,
        [seed.contractorId, technicianId, seed.credentialCode, randomUUID()],
      );
      const candidate = await one(
        `INSERT INTO fulfillment.match_candidates
           (service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
         VALUES ($1, $2, 'ELIGIBLE', now() - interval '1 minute') RETURNING id`,
        [requestId, technicianId],
      );
      const offer = await one(
        `INSERT INTO fulfillment.job_offers
           (match_candidate_id, service_request_id, technician_id, state, offered_at, expires_at)
         VALUES ($1, $2, $3, 'OFFERED', now(), now() + ($4 || ' seconds')::interval) RETURNING id`,
        [candidate.id, requestId, technicianId, String(seed.expiresInSeconds)],
      );
      offers.push({ offer_id: offer.id, technician_id: technicianId, user_id: userId });
    }
    return { request_id: requestId, offers };
  });
}

/**
 * FIX-VS-004 Part 2a: the OUTCOME of the Wave 3 onboarding for each technician, and nothing more. The
 * onboarding path itself is proven in the browser by `vs-003-onboarding.spec.ts` (and on the API by
 * the Part 1 suites); repeating it per technician here would only repeat that proof. Seeded, as
 * `seedFulfillmentWorld` seeds it: the company membership and the `technician` role, an `ACTIVE`
 * technician row and one `VERIFIED` credential of the fixture compliance code. Deliberately NOT
 * seeded, because the journey makes them through the real routes and screens the Staging run uses:
 * the trade, the skill and the technician's skill (staff, FIX-SUP-006), the service zone (the
 * company's administrator), the availability (the technician's own page), every request, candidate
 * and offer (the homeowner's booking and matching). The company itself is created through
 * `createContractor`.
 */
export async function seedActiveTechnicians(
  database: Database,
  seed: {
    readonly contractorId: string;
    readonly subjects: readonly string[];
    readonly credentialCode: string;
  },
): Promise<readonly { readonly technician_id: string; readonly user_id: string }[]> {
  return database.transaction(async (tx) => {
    const made: { technician_id: string; user_id: string }[] = [];
    for (const subject of seed.subjects) {
      const user = (
        await tx.query('SELECT user_id FROM identity.auth_identity_references WHERE subject = $1', [
          subject,
        ])
      ).rows[0] as { user_id: string } | undefined;
      if (user === undefined) throw new Error('the technician principal is not registered');
      await tx.query(
        'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [seed.contractorId, user.user_id],
      );
      await tx.query(
        `INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id)
           SELECT $1, r.id, 'organization', $2 FROM identity.roles r
            WHERE r.key = 'technician'
              AND NOT EXISTS (
                SELECT 1 FROM identity.role_assignments x
                 WHERE x.user_id = $1 AND x.role_id = r.id AND x.scope_id = $2
                   AND x.revoked_at IS NULL)`,
        [user.user_id, seed.contractorId],
      );
      // a second call for the same person is safe: the existing technician row is returned as it is
      const existing = (
        await tx.query(
          'SELECT id FROM supply.technicians WHERE contractor_id = $1 AND user_id = $2',
          [seed.contractorId, user.user_id],
        )
      ).rows[0] as { id: string } | undefined;
      if (existing !== undefined) {
        made.push({ technician_id: existing.id, user_id: user.user_id });
        continue;
      }
      const technician = (
        await tx.query(
          `INSERT INTO supply.technicians (contractor_id, user_id, status) VALUES ($1, $2, 'ACTIVE') RETURNING id`,
          [seed.contractorId, user.user_id],
        )
      ).rows[0] as { id: string };
      await tx.query(
        `INSERT INTO supply.credentials
           (contractor_id, technician_id, kind, credential_code, status, submitted_at, expires_at,
            decided_at, decided_by_user_id)
         VALUES ($1, $2, 'OTHER', $3, 'VERIFIED', now() - interval '2 days', now() + interval '365 days',
                 now() - interval '1 day', $4)`,
        [seed.contractorId, technician.id, seed.credentialCode, randomUUID()],
      );
      made.push({ technician_id: technician.id, user_id: user.user_id });
    }
    return made;
  });
}

/** What the browser run left for a request: assignment rows and each offer's state (ids and counts only). */
export async function fulfillmentRows(
  database: Database,
  requestId: string,
): Promise<{
  readonly assignments: number;
  /** FIX-VS-004 Part 2a: the assignments not ended (at most one by the domain's rule). */
  readonly live_assignments: number;
  readonly offers: readonly { readonly id: string; readonly state: string }[];
  readonly request_state: string;
}> {
  return database.transaction(async (tx) => {
    const assignments = await tx.query(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE ended_at IS NULL)::int AS live
         FROM fulfillment.assignments WHERE service_request_id = $1`,
      [requestId],
    );
    const offers = await tx.query(
      'SELECT id, state FROM fulfillment.job_offers WHERE service_request_id = $1 ORDER BY id',
      [requestId],
    );
    const request = await tx.query('SELECT state FROM fulfillment.service_requests WHERE id = $1', [
      requestId,
    ]);
    return {
      assignments: (assignments.rows[0] as { n: number }).n,
      live_assignments: (assignments.rows[0] as { live: number }).live,
      offers: offers.rows as { id: string; state: string }[],
      request_state: (request.rows[0] as { state: string }).state,
    };
  });
}
