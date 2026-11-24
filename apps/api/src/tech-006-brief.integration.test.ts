import { randomUUID } from 'node:crypto';

import { createHomeIntelligenceApplication } from '@fixora/domain-home-intelligence/application';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  mediaProcessingCase,
  publishedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { ADDRESS, createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-TECH-006 Part A over HTTP, the real pipeline, PostgreSQL and the real `Authorizer`: the
 * technician diagnostic brief. The assigned technician reads governed words, the equipment and the
 * area; nobody else learns anything, and every refusal is the same bytes; access ends with the
 * assignment; a stopped case is told as STOPPED with the safety notice alone; the media are not
 * released and no link exists; the property context holds only allowlisted facts (none yet).
 */
const KEY = 'technician.diagnostic-brief.read';
const PROSE = 'needle-reviewer-prose-about-the-blower';

describe('FIX-TECH-006 Part A: the technician diagnostic brief over HTTP', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let companyA: Company;
  let colleague: Person;
  let outsider: Company;
  let technicianId = '';
  let ownerUserId = '';
  let ownerHouseholdId = '';
  let propertyId = '';
  let equipmentId = '';
  let caseId = '';

  const sql = <R extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => world.sql<R>(text, params);

  beforeAll(async () => {
    api = await startIdentityApi();
    world = new SupplyWorld(a());
    await world.start();
    companyA = await world.company();
    outsider = await world.company();
    colleague = await world.member(companyA.id, 'technician');
    technicianId = randomUUID();
    for (const [id, who, org] of [
      [technicianId, companyA.tech, companyA.id],
      [randomUUID(), colleague, companyA.id],
      [randomUUID(), outsider.tech, outsider.id],
    ] as const) {
      await sql(
        "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
        [id, org, who.userId],
      );
    }
    const fixtures = await setUpDiagnosisActors(a());
    const owner = await homeowner(a());
    ownerUserId = owner.userId;
    ownerHouseholdId = owner.householdId;
    const created = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(created.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
    const post = (operationId: string, path: string, body: Record<string, unknown>) =>
      a().call({
        operationId,
        method: 'POST',
        path: `/api/v1/properties/${propertyId}${path}`,
        principal: owner.principal,
        body,
      });
    const system = await post('addPropertySystem', '/systems', {
      expected_version: 1,
      category_key: 'heating_cooling',
    });
    const systemId = (system.data.system as { system_id: string }).system_id;
    const item = await post('addEquipment', '/equipment', {
      expected_version: 2,
      system_id: systemId,
      category_key: 'heat_pump',
    });
    equipmentId = (item.data.equipment as { equipment_id: string }).equipment_id;
    await post('identifyEquipment', `/equipment/${equipmentId}/identification`, {
      expected_version: 3,
      identifier_type: 'serial',
      value: 'HP-SERIAL-1',
    });
    await post('identifyEquipment', `/equipment/${equipmentId}/identification`, {
      expected_version: 4,
      identifier_type: 'model',
      value: 'HP-MODEL-2',
    });
    caseId = (await publishedCase(a(), fixtures, PROSE)).caseId;
    await sql('UPDATE diagnosis.diagnostic_cases SET equipment_id = $2 WHERE id = $1', [
      caseId,
      equipmentId,
    ]);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  /** A request booked from the published case, with a live assignment to `technician` unless told not to. */
  async function seed(
    options: { assignment?: boolean; technician?: string; caseId?: string } = {},
  ) {
    const requestId = randomUUID();
    const candidateId = randomUUID();
    await sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, ownerUserId, propertyId, options.caseId ?? caseId],
    );
    await sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, options.technician ?? technicianId],
    );
    if (options.assignment !== false) {
      await sql(
        `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
         VALUES ($1, $2, $3, $4, now())`,
        [randomUUID(), candidateId, requestId, options.technician ?? technicianId],
      );
    }
    return requestId;
  }
  const brief = (requestId: string, who?: Person): Promise<CallResult> =>
    a().call({
      operationId: 'getTechnicianDiagnosticBrief',
      method: 'GET',
      path: `/api/v1/technician/service-requests/${requestId}/diagnostic-brief`,
      ...(who === undefined ? {} : { principal: who.principal }),
    });
  const refusalBytes = (got: CallResult): string => {
    const rest = Object.fromEntries(Object.entries(got.body).filter(([key]) => key !== 'meta'));
    return JSON.stringify([got.status, rest]);
  };
  const counts = async () => ({
    audit: (await sql<{ n: string }>('SELECT count(*)::text AS n FROM platform.audit_events'))[0]
      ?.n,
    outbox: (await sql<{ n: string }>('SELECT count(*)::text AS n FROM platform.outbox_events'))[0]
      ?.n,
    mediaAudit: (
      await sql<{ n: string }>(
        "SELECT count(*)::text AS n FROM platform.audit_events WHERE action = 'technician-brief.media-read'",
      )
    )[0]?.n,
  });

  test('the assigned technician reads the brief: exactly the specified fields, governed words, equipment and area, media not released', async () => {
    const requestId = await seed();
    const before = await counts();
    const got = await brief(requestId, companyA.tech);
    expect(got.status).toBe(200);
    expect(Object.keys(got.data).sort()).toEqual(
      [
        'area',
        'equipment',
        'label',
        'media',
        'presentation',
        'property_context',
        'recommendations',
        'request_id',
        'safety',
        'scope',
        'state',
        'technician_confirmed',
      ].sort(),
    );
    expect(got.data).toMatchObject({
      state: 'READY',
      label: 'PRELIMINARY',
      technician_confirmed: false,
      request_id: requestId,
      scope: null,
      area: { postal_code: '77406', service_region_id: null },
      equipment: { category_key: 'heat_pump', model: 'HP-MODEL-2', serial: 'HP-SERIAL-1' },
      recommendations: [{ source_type: 'HUMAN_REVIEWED', confidence: null }],
    });
    expect(Object.keys(got.data.safety as object)).toEqual(['notice']);
    expect(Object.keys(got.data.presentation as object).sort()).toEqual(
      [
        'confidence_notice',
        'limitations_notice',
        'preliminary_label',
        'release_status',
        'reviewed_notice',
        'wording_set_id',
        'wording_version',
      ].sort(),
    );
    // the property context: the system's category, and NO fact: the allowlist is empty until OD-W4-16
    expect(got.data.property_context).toEqual({
      systems: [{ category_key: 'heating_cooling' }],
      facts: [],
    });
    // media: NOT_RELEASED, no link of any kind until OD-W4-15 is decided
    expect(got.data.media).toEqual({ state: 'NOT_RELEASED', assets: [] });
    const text = JSON.stringify(got.body);
    for (const secret of [
      caseId,
      propertyId,
      ownerUserId,
      ownerHouseholdId,
      ADDRESS.line1,
      ADDRESS.city,
      'TEST_INSPECT_BLOWER',
      PROSE,
      'memory://',
      'diagnostics/',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(text).not.toMatch(
      /price|estimate|quote|\$\d|diagnostic_case|property_id|household|requester|latitude|longitude|e-?mail|phone/i,
    );
    // a read writes nothing: no audit row (no link was minted), no event
    expect(await counts()).toEqual(before);
  });

  test('no oracle: every case that is not the caller own live assignment answers the same bytes', async () => {
    const mine = await seed();
    const unassigned = await seed({ assignment: false });
    const ended = await seed();
    await sql(
      "UPDATE fulfillment.assignments SET ended_at = now(), end_reason = 'REQUEST_CANCELLED' WHERE service_request_id = $1",
      [ended],
    );
    const unknown = randomUUID();
    // M1: a technician with a LIVE assignment of their own whose Supply row is SUSPENDED or INACTIVE
    // (removed) is refused: the brief is a privacy read and needs an ACTIVE assignee
    const standing = async (status: 'SUSPENDED' | 'INACTIVE') => {
      const person = await world.member(companyA.id, 'technician');
      const id = randomUUID();
      await sql(
        'INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, $4)',
        [id, companyA.id, person.userId, status],
      );
      return { person, requestId: await seed({ technician: id }) };
    };
    const suspended = await standing('SUSPENDED');
    const removed = await standing('INACTIVE');
    const who: readonly [string, Person, string][] = [
      ['colleague of the same company', colleague, mine],
      ['technician of another company', outsider.tech, mine],
      ['administrator of the same company', companyA.admin, mine],
      ['no live assignment', companyA.tech, unassigned],
      ['an ended assignment', companyA.tech, ended],
      ['an unknown request', companyA.tech, unknown],
      ['a user with no technician row', world.reviewer, mine],
      ['a suspended technician with a live assignment', suspended.person, suspended.requestId],
      ['a removed (inactive) technician with a live assignment', removed.person, removed.requestId],
    ];
    const answers = new Set<string>();
    for (const [label, person, requestId] of who) {
      const got = await brief(requestId, person);
      expect([label, got.status, got.code]).toEqual([
        label,
        403,
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      ]);
      answers.add(refusalBytes(got));
    }
    // nine different refusals, one body
    expect(answers.size).toBe(1);
    // the homeowner who made the request is no technician either
    const owner = await a().call({
      operationId: 'getTechnicianDiagnosticBrief',
      method: 'GET',
      path: `/api/v1/technician/service-requests/${mine}/diagnostic-brief`,
      principal: (await homeowner(a())).principal,
    });
    expect(refusalBytes(owner)).toBe([...answers][0]);
    // and anonymous is a 401, before anything is looked up
    expect((await brief(mine)).status).toBe(401);
  });

  test('a suspended technician reads again once ACTIVE: the refusal is the status, not the assignment', async () => {
    const person = await world.member(companyA.id, 'technician');
    const id = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'SUSPENDED')",
      [id, companyA.id, person.userId],
    );
    const requestId = await seed({ technician: id });
    expect((await brief(requestId, person)).status).toBe(403);
    // the assignment itself is untouched and the shared assignment read is NOT narrowed (other routes do not move)
    const assignment = await a().call({
      operationId: 'getAssignment',
      method: 'GET',
      path: `/api/v1/technician/service-requests/${requestId}/assignment`,
      principal: person.principal,
    });
    expect(assignment.status).toBe(200);
    await sql("UPDATE supply.technicians SET status = 'ACTIVE' WHERE id = $1", [id]);
    expect((await brief(requestId, person)).status).toBe(200);
  });

  test('a removed member (membership ended) of the company is refused by the authorizer; only the assignee sees that code', async () => {
    const person = await world.member(companyA.id, 'technician');
    const id = randomUUID();
    await sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [id, companyA.id, person.userId],
    );
    const requestId = await seed({ technician: id });
    expect((await brief(requestId, person)).status).toBe(200);
    await sql(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_id = $2',
      [person.userId, companyA.id],
    );
    await world.endMembership(companyA.id, person.userId);
    const got = await brief(requestId, person);
    expect([got.status, got.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(got.data.recommendations).toBeUndefined();
  });

  test('access ends with the assignment: the next read after it ends is the refusal, and no link is minted', async () => {
    const requestId = await seed();
    expect((await brief(requestId, companyA.tech)).status).toBe(200);
    await sql(
      "UPDATE fulfillment.assignments SET ended_at = now(), end_reason = 'REQUEST_CANCELLED' WHERE service_request_id = $1",
      [requestId],
    );
    const after = await brief(requestId, companyA.tech);
    expect([after.status, after.code]).toEqual([403, 'FULFILLMENT_ACTOR_NOT_PERMITTED']);
    expect(after.data.media).toBeUndefined();
    expect((await counts()).mediaAudit).toBe('0');
  });

  test('the permission is its own: withdrawing only technician.diagnostic-brief.read refuses the brief and nothing else', async () => {
    const requestId = await seed();
    await sql(
      `DELETE FROM identity.role_permissions WHERE permission_id = (SELECT id FROM identity.permissions WHERE key = $1)
         AND role_id = (SELECT id FROM identity.roles WHERE key = 'technician')`,
      [KEY],
    );
    try {
      const refused = await brief(requestId, companyA.tech);
      expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      const assignment = await a().call({
        operationId: 'getAssignment',
        method: 'GET',
        path: `/api/v1/technician/service-requests/${requestId}/assignment`,
        principal: companyA.tech.principal,
      });
      expect(assignment.status).toBe(200);
    } finally {
      await sql(
        `INSERT INTO identity.role_permissions (role_id, permission_id)
         SELECT r.id, p.id FROM identity.roles r CROSS JOIN identity.permissions p
          WHERE r.key = 'technician' AND p.key = $1`,
        [KEY],
      );
    }
    expect((await brief(requestId, companyA.tech)).status).toBe(200);
  });

  test('a stopped case: 200 STOPPED, the safety notice first and alone; no equipment, area, context, recommendation or media', async () => {
    const stoppedCase = await publishedCaseFor();
    const requestId = await seed({ caseId: stoppedCase });
    expect((await brief(requestId, companyA.tech)).data.state).toBe('READY');
    await sql(
      "UPDATE diagnosis.human_reviews SET outcome = 'SAFETY_ESCALATION' WHERE diagnostic_case_id = $1",
      [stoppedCase],
    );
    const got = await brief(requestId, companyA.tech);
    expect(got.status).toBe(200);
    expect(got.data).toMatchObject({
      state: 'STOPPED',
      recommendations: [],
      presentation: null,
      scope: null,
      equipment: null,
      area: { postal_code: null, service_region_id: null },
      property_context: { systems: [], facts: [] },
      media: { state: 'NOT_RELEASED', assets: [] },
    });
    expect(typeof (got.data.safety as { notice: string }).notice).toBe('string');
    expect(JSON.stringify(got.body)).not.toContain('heat_pump');
  });

  test('a case that is not a result yet is the 409 not-ready; an unknown case is the one refusal of a non-assigned request', async () => {
    const fixtures = await setUpDiagnosisActors(a());
    const early = await mediaProcessingCase(a(), fixtures);
    const notReady = await brief(await seed({ caseId: early.caseId }), companyA.tech);
    expect([notReady.status, notReady.code]).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);
    // a request whose case does not exist (a data fault) reads as a non-assigned request: nothing says why
    const requestId = await seed();
    await sql('ALTER TABLE fulfillment.service_requests DISABLE TRIGGER ALL');
    try {
      await sql('UPDATE fulfillment.service_requests SET diagnostic_case_id = $2 WHERE id = $1', [
        requestId,
        randomUUID(),
      ]);
    } finally {
      await sql('ALTER TABLE fulfillment.service_requests ENABLE TRIGGER ALL');
    }
    const unknownCase = await brief(requestId, companyA.tech);
    expect([unknownCase.status, unknownCase.code]).toEqual([
      403,
      'FULFILLMENT_ACTOR_NOT_PERMITTED',
    ]);
  });

  test('a failing read fails closed with a stable code and no partial body (S6): Home, then Diagnosis', async () => {
    const requestId = await seed();
    for (const schema of ['home', 'diagnosis']) {
      a().faults.onStatement((sql) => {
        if (sql.includes(`${schema}.`)) throw new Error(`the ${schema} read failed`);
      });
      try {
        const got = await brief(requestId, companyA.tech);
        expect(got.status, schema).toBeGreaterThanOrEqual(500);
        expect(typeof got.code, schema).toBe('string');
        const text = JSON.stringify(got.body);
        for (const part of ['safety', 'recommendations', 'media', 'equipment', 'area']) {
          expect(text, `${schema} ${part}`).not.toContain(`"${part}"`);
        }
      } finally {
        a().faults.onStatement(undefined);
      }
    }
    expect((await brief(requestId, companyA.tech)).status).toBe(200);
  });

  test('the property context holds allowlisted facts only, with no provenance, actor, address or identifier', async () => {
    const reading = (allowlist: readonly string[]) =>
      createHomeIntelligenceApplication({
        database: a().database,
        outbox: { append: () => Promise.reject(new Error('no events')) },
        logger: createLogger({
          identity: {
            service_name: 'fixora-api',
            service_version: 'test',
            environment: 'development',
          },
          sink: createMemorySink(),
        }),
        telemetry: NOOP_TELEMETRY,
        technicianFactAllowlist: allowlist,
      });
    const factId = randomUUID();
    await a().database.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO home.fact_provenance (fact_id, property_id, source_type, source_reference,
           observed_at, recorded_at, confidence, status, created_by_type, created_by_id, supersedes_fact_id)
         VALUES ($1, $2, 'USER_PROVIDED', NULL, now(), now(), NULL, 'REPORTED', 'user', $3, NULL)`,
        [factId, propertyId, ownerUserId],
      );
      await tx.query(
        `INSERT INTO home.facts (id, property_id, subject_type, system_id, equipment_id, attribute, value, status)
         VALUES ($1, $2, 'property', NULL, NULL, 'roof_age_years', '12'::jsonb, 'REPORTED')`,
        [factId, propertyId],
      );
    });
    const none = await reading([]).queries.getPropertyContextForTechnician(propertyId, equipmentId);
    expect(none.facts).toEqual([]);
    const allowed = await reading(['roof_age_years']).queries.getPropertyContextForTechnician(
      propertyId,
      equipmentId,
    );
    expect(allowed.facts).toEqual([
      { subject: 'property', attribute: 'roof_age_years', value: 12, status: 'REPORTED' },
    ]);
    const text = JSON.stringify(allowed);
    for (const secret of [ownerUserId, ownerHouseholdId, propertyId, factId, ADDRESS.line1]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(text).not.toMatch(/created_by|provenance|dispute|confidence|household|address|source/i);
    // another property's equipment is not this property's: no equipment, never an error
    expect(
      (await reading([]).queries.getPropertyContextForTechnician(propertyId, randomUUID()))
        .equipment,
    ).toBeNull();
    // an archived or unknown property is the not-found the composition maps to the one refusal
    await expect(
      reading([]).queries.getPropertyContextForTechnician(randomUUID(), null),
    ).rejects.toMatchObject({ code: 'HOME_PROPERTY_NOT_FOUND' });
  });

  /** A second published case for the tests that change a case's state. */
  async function publishedCaseFor(): Promise<string> {
    const fixtures = await setUpDiagnosisActors(a());
    return (await publishedCase(a(), fixtures, PROSE)).caseId;
  }
});
