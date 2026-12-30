import { readFileSync } from 'node:fs';

import {
  ELIGIBILITY_REASON_BLOCKS,
  blockOfReason,
  createCandidatePool,
} from '@fixora/domain-marketplace-fulfillment/application';
import {
  ELIGIBILITY_REASONS,
  coverageOfArea,
  evaluateEligibility,
} from '@fixora/domain-marketplace-supply';
import { describe, expect, test } from 'vitest';

import {
  type CandidatePoolDeps,
  createCandidatePoolAdapter,
  createEligibilitySources,
  createFulfillmentPolicyAdapter,
  createRegionTimeZoneAdapter,
} from './fulfillment.js';

/**
 * The shared composition module over FAKE providers (FIX-FUL-002; FIX-FUL-009 D-1 and review M3). The
 * fake Supply facade answers with Supply's OWN rules (`coverageOfArea`, `evaluateEligibility`) over
 * fixture rows, as the real facade does over its tables, so these cases exercise the one assembly and
 * the forwarding, not a copy of a rule. The real providers on PostgreSQL are the port contract suites
 * (`apps/worker/src/fulfillment-ports.integration.test.ts` for the composition both deployables share).
 */
const T = '00000000-0000-4000-8000-000000000001';
const C = '00000000-0000-4000-8000-0000000000c1';
const REQUEST = '11111111-1111-4111-8111-111111111111';
const REGION = '22222222-2222-4222-8222-222222222222';
const TRADE_ID = '33333333-3333-4333-8333-333333333333';
const SKILL = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-11-10T12:00:00Z');
const FUTURE = new Date('2027-01-01T00:00:00Z');
const REQ = {
  serviceRequestId: REQUEST,
  tradeCode: 'PLUMBING',
  serviceRegionId: REGION,
  postalCode: '77406',
  requesterUserId: '55555555-5555-4555-8555-555555555555',
  propertyId: '66666666-6666-4666-8666-666666666666',
};
/** The user behind the technician row, and a home they may access that is not the job's. */
const TECH_USER = '77777777-7777-4777-8777-777777777777';
const OTHER_HOME = '88888888-8888-4888-8888-888888888888';
const noHome: CandidatePoolDeps['identity'] = {
  getPropertyAccess: (userId) => Promise.resolve({ userId, propertyIds: [] }),
};

interface Rows {
  status: string;
  skillIds: string[];
  credentials: { credentialCode: string; status: string; expiresAt: Date | null }[];
  zones: { tradeId: string | null; serviceRegionId: string | null; postalCode: string | null }[];
  availability: { startsAt: Date; endsAt: Date }[];
}
const rows = (over: Partial<Rows> = {}): Rows => ({
  status: 'ACTIVE',
  skillIds: [SKILL],
  credentials: [{ credentialCode: 'LICENSE_X', status: 'VERIFIED', expiresAt: FUTURE }],
  zones: [{ tradeId: null, serviceRegionId: REGION, postalCode: null }],
  availability: [
    { startsAt: new Date('2026-11-12T09:00:00Z'), endsAt: new Date('2026-11-12T17:00:00Z') },
  ],
  ...over,
});

/** A fake Supply facade answering with Supply's own rules over the given rows (`null`: unknown technician). */
function supplyOver(
  get: () => Rows | null,
  extra: Partial<CandidatePoolDeps['supply']> = {},
  techUser: string | null | undefined = TECH_USER,
): CandidatePoolDeps['supply'] {
  return {
    techniciansForTrade: () =>
      Promise.resolve({ tradeId: TRADE_ID, skillIds: [SKILL], technicianIds: [T] }),
    technicianMatchingFacts: (technicianId, area) => {
      const r = get();
      return Promise.resolve(
        r === null
          ? null
          : {
              technicianId,
              contractorId: C,
              userId: techUser,
              skillIds: r.skillIds,
              availability: r.availability,
              coverage: coverageOfArea(r.zones, area),
            },
      );
    },
    evaluateTechnicianEligibility: (_technicianId, outside) => {
      const r = get();
      if (r === null) return Promise.resolve(null);
      const result = evaluateEligibility(r.status as Parameters<typeof evaluateEligibility>[0], {
        credentials: r.credentials as Parameters<typeof evaluateEligibility>[1]['credentials'],
        skillIds: r.skillIds,
        ...outside,
      });
      return Promise.resolve({ eligible: result.eligible, reasons: result.reasons });
    },
    ...extra,
  };
}

const requirementSet = {
  kind: 'REQUIREMENT_SET' as const,
  policyName: 'trust-risk.technician-compliance',
  policyVersion: 1,
  policyVersionLabel: 'v1',
  requiredCredentialCodes: ['LICENSE_X'],
  requiredSkillIds: [],
  decisionId: 'd',
};

function adapter(
  over: {
    rows?: Rows | null;
    requirements?: unknown;
    block?: 'CLEAR' | 'BLOCKED' | 'UNKNOWN' | Error;
    regionKnown?: boolean | Error;
    clock?: () => Date;
    /** The user of the technician row (`null`: none yet; `undefined`: missing from the answer). */
    techUser?: string | null | undefined;
    homes?: readonly string[] | Error;
  } = {},
) {
  const clock = over.clock ?? (() => NOW);
  return createCandidatePoolAdapter({
    supply: supplyOver(
      () => ('rows' in over ? (over.rows ?? null) : rows()),
      {},
      'techUser' in over ? over.techUser : TECH_USER,
    ),
    identity: {
      getPropertyAccess: (userId) =>
        over.homes instanceof Error
          ? Promise.reject(over.homes)
          : Promise.resolve({ userId, propertyIds: over.homes ?? [OTHER_HOME] }),
    },
    requirements: {
      requirementsFor: () =>
        over.requirements instanceof Error
          ? Promise.reject(over.requirements)
          : Promise.resolve((over.requirements ?? requirementSet) as never),
    },
    blocks: {
      stateOf: () => {
        const block = over.block ?? 'CLEAR';
        return block instanceof Error
          ? Promise.reject(block)
          : Promise.resolve({ state: block, reasonCodes: [] });
      },
    },
    regionKnown: () => {
      const known = over.regionKnown ?? true;
      return known instanceof Error ? Promise.reject(known) : Promise.resolve(known);
    },
    clock,
    listLimit: 10,
  });
}

describe('the Fulfillment candidate pool through the shared composition (the single assembly)', () => {
  test('an eligible technician: bound to the request, stamped at compute time, with its availability', async () => {
    const [one] = await adapter().assess(REQ);
    expect(one?.finding).toMatchObject({
      technicianId: T,
      serviceRequestId: REQUEST,
      outcome: 'ELIGIBLE',
      blocks: [],
      evaluatedAt: NOW,
    });
    expect(one?.availability).toHaveLength(1);
  });

  test.each([
    [
      'an expired credential',
      {
        credentials: [
          {
            credentialCode: 'LICENSE_X',
            status: 'VERIFIED',
            expiresAt: new Date('2026-01-01T00:00:00Z'),
          },
        ],
      },
      'CREDENTIAL',
    ],
    ['an inactive technician', { status: 'INACTIVE' }, 'POLICY'],
    [
      'a zone of another region and ZIP',
      { zones: [{ tradeId: null, serviceRegionId: TRADE_ID, postalCode: '10001' }] },
      'ZONE',
    ],
    [
      'a zone for another trade',
      { zones: [{ tradeId: SKILL, serviceRegionId: REGION, postalCode: null }] },
      'ZONE',
    ],
    ['no skill of the trade', { skillIds: [TRADE_ID] }, 'TRADE'],
    ['no availability set', { availability: [] }, 'AVAILABILITY'],
  ] as const)('%s is a hard block, whatever the other answers say', async (_name, over, block) => {
    const [one] = await adapter({ rows: rows(over as Partial<Rows>) }).assess(REQ);
    expect(one?.finding.outcome).toBe('INELIGIBLE');
    expect(one?.finding.blocks).toContain(block);
  });

  test('an active block, an unreadable block state and a missing requirement set are refusals', async () => {
    for (const over of [
      { block: 'BLOCKED' as const },
      { block: 'UNKNOWN' as const },
      { block: new Error('down') },
      { requirements: { kind: 'NO_REQUIREMENT_SET', reason: 'NO_ACTIVE_POLICY' } },
      { requirements: new Error('down') },
    ]) {
      const [one] = await adapter(over).assess(REQ);
      expect(one?.finding.outcome, JSON.stringify(Object.keys(over))).toBe('INELIGIBLE');
      expect(one?.finding.blocks).toContain('POLICY');
    }
  });

  test('a ZIP zone with the request ZIP covers it; a region Home Intelligence cannot confirm does not', async () => {
    const zip = rows({ zones: [{ tradeId: null, serviceRegionId: null, postalCode: '77406' }] });
    expect(
      (await adapter({ rows: zip, regionKnown: new Error('down') }).assess(REQ))[0]?.finding
        .outcome,
    ).toBe('ELIGIBLE');
    const region = await adapter({ regionKnown: new Error('down') }).assess(REQ);
    expect(region[0]?.finding.blocks).toContain('ZONE');
    expect((await adapter({ regionKnown: false }).assess(REQ))[0]?.finding.blocks).toContain(
      'ZONE',
    );
  });

  test('a technician Supply does not know is null for assessOne and absent from assess', async () => {
    expect(await adapter({ rows: null }).assessOne(REQ, T)).toBeNull();
    expect(await adapter({ rows: null }).assess(REQ)).toEqual([]);
  });

  test('evaluatedAt is read after the reads: the clock is asked after Supply answers', async () => {
    let calls = 0;
    const [one] = await adapter({
      clock: () => {
        calls += 1;
        return new Date(NOW.getTime() + calls * 1000);
      },
    }).assess(REQ);
    expect(one?.finding.evaluatedAt.getTime()).toBeGreaterThan(NOW.getTime() + 1000);
  });

  test('a failing Supply read rejects (the command treats it as unavailable)', async () => {
    const failing = createCandidatePoolAdapter({
      supply: supplyOver(() => rows(), {
        techniciansForTrade: () => Promise.reject(new Error('down')),
      }),
      identity: noHome,
      requirements: { requirementsFor: () => Promise.resolve({} as never) },
      blocks: { stateOf: () => Promise.resolve({ state: 'CLEAR', reasonCodes: [] }) },
      regionKnown: () => Promise.resolve(true),
      listLimit: 10,
    });
    await expect(failing.assess(REQ)).rejects.toThrow('down');
    const evaluating = createCandidatePoolAdapter({
      supply: supplyOver(() => rows(), {
        evaluateTechnicianEligibility: () => Promise.reject(new Error('down')),
      }),
      identity: noHome,
      requirements: { requirementsFor: () => Promise.resolve(requirementSet as never) },
      blocks: { stateOf: () => Promise.resolve({ state: 'CLEAR', reasonCodes: [] }) },
      regionKnown: () => Promise.resolve(true),
      listLimit: 10,
    });
    await expect(evaluating.assessOne(REQ, T)).rejects.toThrow('down');
  });

  test('assessOne reads the technician live at the decision: a skill removed since is a TRADE block', async () => {
    let current = rows();
    const pool = createCandidatePoolAdapter({
      supply: supplyOver(() => current),
      identity: noHome,
      requirements: { requirementsFor: () => Promise.resolve(requirementSet as never) },
      blocks: { stateOf: () => Promise.resolve({ state: 'CLEAR', reasonCodes: [] }) },
      regionKnown: () => Promise.resolve(true),
      clock: () => NOW,
      listLimit: 10,
    });
    expect((await pool.assessOne(REQ, T))?.finding.outcome).toBe('ELIGIBLE');
    current = rows({ skillIds: [] });
    expect((await pool.assessOne(REQ, T))?.finding.blocks).toContain('TRADE');
  });

  test('a list limit that is not a positive integer is a programming error', () => {
    expect(() =>
      createCandidatePoolAdapter({
        supply: supplyOver(() => null),
        identity: noHome,
        requirements: { requirementsFor: () => Promise.resolve(null as never) },
        blocks: { stateOf: () => Promise.resolve({ state: 'CLEAR', reasonCodes: [] }) },
        regionKnown: () => Promise.resolve(true),
        listLimit: 0,
      }),
    ).toThrow(TypeError);
  });
});

describe("second review item 2: an unreadable Trust & Risk or Home Intelligence source in the job's mode", () => {
  const strict = { ...REQ, rejectUnavailable: true };
  const unavailableSet = { kind: 'NO_REQUIREMENT_SET', reason: 'POLICY_UNAVAILABLE' };

  test.each([
    ['the requirement set cannot be read', { requirements: unavailableSet }],
    ['the requirement reader rejects', { requirements: new Error('down') }],
    ['the block state is unknown', { block: 'UNKNOWN' as const }],
    ['the block reader rejects', { block: new Error('down') }],
    ['the region check rejects', { regionKnown: new Error('down') }],
  ])(
    "%s: the job's assessment rejects (a retry); every other caller reads a refusal, never eligible",
    async (_name, over) => {
      await expect(adapter(over).assess(strict)).rejects.toThrow('eligibility source unavailable');
      await expect(adapter(over).assessOne(strict, T)).rejects.toThrow(
        'eligibility source unavailable',
      );
      const [one] = await adapter(over).assess(REQ);
      expect(one?.finding.outcome).toBe('INELIGIBLE');
      expect(one?.finding.blocks.some((b) => b === 'POLICY' || b === 'ZONE')).toBe(true);
    },
  );

  test('a definite answer is not an outage: no active policy and a block refuse in both modes', async () => {
    for (const over of [
      { requirements: { kind: 'NO_REQUIREMENT_SET', reason: 'NO_ACTIVE_POLICY' } },
      { block: 'BLOCKED' as const },
    ]) {
      const [one] = await adapter(over).assess(strict);
      expect(one?.finding).toMatchObject({ outcome: 'INELIGIBLE', blocks: ['POLICY'] });
    }
    expect((await adapter().assess(strict))[0]?.finding.outcome).toBe('ELIGIBLE');
  });
});

describe('nobody is matched with a job of their own household ("independent" as in OD-SVC-003-04)', () => {
  const strict = { ...REQ, rejectUnavailable: true };

  test.each([
    ['the person who asked for it', { techUser: REQ.requesterUserId }],
    ['an owner or member of its household', { homes: [OTHER_HOME, REQ.propertyId] }],
  ])('%s is refused with its own block, in every mode', async (_name, over) => {
    for (const request of [REQ, strict]) {
      const one = await adapter(over).assessOne(request, T);
      expect(one?.finding).toMatchObject({ outcome: 'INELIGIBLE', blocks: ['OWN_HOUSEHOLD'] });
      expect((await adapter(over).assess(request))[0]?.finding.outcome).toBe('INELIGIBLE');
    }
  });

  test('a person of another household, and a row without a user, are not refused', async () => {
    for (const over of [{ homes: [OTHER_HOME] }, { homes: [] }, { techUser: null }]) {
      expect((await adapter(over).assessOne(REQ, T))?.finding.outcome).toBe('ELIGIBLE');
    }
  });

  test.each([
    ['the user of the technician', { techUser: 7 as never }],
    ['the homes of the person', { homes: new Error('down') }],
    ['an answer that is no list', { homes: 'all' as never }],
  ])('%s cannot be read: no answer in any mode, never eligible', async (_name, over) => {
    for (const request of [REQ, strict]) {
      await expect(adapter(over).assessOne(request, T)).rejects.toThrow('independence');
      await expect(adapter(over).assess(request)).rejects.toThrow('independence');
    }
  });

  test('a technician refused for another reason is refused without the read of their homes', async () => {
    const down = new Error('down');
    const one = await adapter({ rows: rows({ availability: [] }), homes: down }).assessOne(REQ, T);
    expect(one?.finding.blocks).toEqual(['AVAILABILITY']);
  });
});

describe('only the availability is asked (moving a visit that is already agreed)', () => {
  const request = { ...REQ, availabilityOnly: true };

  test('the homes of the person are not read, and the answer never passes as eligible', async () => {
    const one = await adapter({ homes: new Error('down') }).assessOne(request, T);
    expect(one?.finding).toMatchObject({ outcome: 'UNDETERMINED', blocks: [] });
    expect(one?.availability).toEqual(rows().availability);
  });

  test('a technician refused for another reason stays refused', async () => {
    const one = await adapter({ rows: rows({ skillIds: [] }) }).assessOne(request, T);
    expect(one?.finding.outcome).toBe('INELIGIBLE');
  });
});

/**
 * FIX-FUL-009 review M3: the one table Fulfillment holds of Supply's vocabulary. This suite is in
 * `@fixora/api`, which depends on both domains, so it runs again whenever either side changes.
 */
describe("the reason table: Supply's reasons onto Fulfillment's blocks", () => {
  test("every reason Supply's rule can answer is mapped, and nothing else is", () => {
    expect(Object.keys(ELIGIBILITY_REASON_BLOCKS).sort()).toEqual([...ELIGIBILITY_REASONS].sort());
    for (const reason of ELIGIBILITY_REASONS) {
      expect(Object.hasOwn(ELIGIBILITY_REASON_BLOCKS, reason), reason).toBe(true);
    }
  });

  test('a reason outside the table is a POLICY refusal, never eligible', async () => {
    expect(blockOfReason('A_NEW_REASON')).toBe('POLICY');
    expect(blockOfReason('toString')).toBe('POLICY');
    const sources = createEligibilitySources({
      supply: supplyOver(() => rows()),
      identity: noHome,
      requirements: { requirementsFor: () => Promise.resolve(requirementSet as never) },
      blocks: { stateOf: () => Promise.resolve({ state: 'CLEAR', reasonCodes: [] }) },
      regionKnown: () => Promise.resolve(true),
    });
    const pool = createCandidatePool(
      { ...sources, evaluate: () => Promise.resolve({ reasons: ['A_NEW_REASON'] }) },
      { clock: () => NOW, listLimit: 10 },
    );
    const [one] = await pool.assess(REQ);
    expect(one?.finding).toMatchObject({ outcome: 'INELIGIBLE', blocks: ['POLICY'] });
  });

  test("the forwarding passes Supply's own answer through: a coverage outside the vocabulary is unknown (ZONE)", async () => {
    const odd = supplyOver(() => rows(), {
      technicianMatchingFacts: (technicianId) =>
        Promise.resolve({
          technicianId,
          contractorId: C,
          userId: TECH_USER,
          skillIds: [SKILL],
          availability: rows().availability,
          coverage: 'MAYBE' as never,
        }),
    });
    const pool = createCandidatePoolAdapter({
      supply: odd,
      identity: noHome,
      requirements: { requirementsFor: () => Promise.resolve(requirementSet as never) },
      blocks: { stateOf: () => Promise.resolve({ state: 'CLEAR', reasonCodes: [] }) },
      regionKnown: () => Promise.resolve(true),
      listLimit: 10,
    });
    expect((await pool.assess(REQ))[0]?.finding.blocks).toContain('ZONE');
  });
});

describe('the Fulfillment policy adapter', () => {
  test('evaluates through the facade and reads the values of the named version', async () => {
    const seen: unknown[] = [];
    const port = createFulfillmentPolicyAdapter({
      evaluatePolicy: (request) => {
        seen.push(request);
        return Promise.resolve({
          decisionId: 'd',
          policyName: request.policyName,
          policyVersion: 'v2',
          outcome: 'allow',
          reasonCodes: ['OK'],
        });
      },
      readDecidedPolicyValues: (request) =>
        Promise.resolve({ ...request, values: { offerExpiryMinutes: 5 } }),
      previewPolicy: (request) => {
        seen.push({ preview: request });
        return Promise.resolve({
          policyName: request.policyName,
          policyVersion: 'v2',
          outcome: 'deny',
          reasonCodes: ['RESCHEDULE_LIMIT_REACHED'],
        });
      },
    });
    const decision = await port.evaluate({
      policyName: 'fulfillment.matching',
      subject: { type: 'service_request', id: REQUEST },
      scope: {},
      context: {},
      operationId: REQUEST,
      actor: { type: 'user', id: T },
    });
    expect(await port.valuesOf(decision)).toEqual({ offerExpiryMinutes: 5 });
    expect(seen).toHaveLength(1);
    // FIX-FUL-007 D-2: the preview passes no operation id and no actor (nothing is recorded)
    const preview = await port.preview?.({
      policyName: 'fulfillment.scheduling',
      subject: { type: 'service_request', id: REQUEST },
      scope: {},
      context: {},
    });
    expect(preview).toEqual({
      policyName: 'fulfillment.scheduling',
      policyVersion: 'v2',
      outcome: 'deny',
      reasonCodes: ['RESCHEDULE_LIMIT_REACHED'],
    });
    expect(seen[1]).toEqual({
      preview: {
        policyName: 'fulfillment.scheduling',
        subject: { type: 'service_request', id: REQUEST },
        scope: {},
        context: {},
      },
    });
  });
});

describe('the region time-zone adapter (FIX-TECH-020, gap G-TECH-020-1)', () => {
  const markets = {
    markets: [
      {
        time_zone: 'America/Chicago',
        service_regions: [{ service_region_id: 'r1' }, { service_region_id: 'r2' }],
      },
      { time_zone: 'America/Denver', service_regions: [{ service_region_id: 'r3' }] },
    ],
  };

  test("one Home Intelligence read; each region asked gets its market's zone; an unknown region is absent", async () => {
    let reads = 0;
    const adapter = createRegionTimeZoneAdapter({
      listMarkets: () => {
        reads += 1;
        return Promise.resolve(markets);
      },
    });
    const zones = await adapter.timeZonesOf(['r1', 'r3', 'unknown']);
    expect([...zones.entries()]).toEqual([
      ['r1', 'America/Chicago'],
      ['r3', 'America/Denver'],
    ]);
    expect(reads).toBe(1);
  });

  test('a failed read propagates (the query reads it as unknown, never a default zone)', async () => {
    const adapter = createRegionTimeZoneAdapter({
      listMarkets: () => Promise.reject(new Error('home down')),
    });
    await expect(adapter.timeZonesOf(['r1'])).rejects.toThrow('home down');
  });
});

test('G-FUL-002-1, Q7a: the API tells Fulfillment whether a placeholder rule may act, by its own environment', () => {
  const bootstrap = readFileSync(new URL('../bootstrap.ts', import.meta.url), 'utf8');
  expect(bootstrap).toMatch(
    /jobParties: createJobPartiesAdapter\(fulfillmentSupply, identityFacade\),\n\s+\/\/[^\n]+\n\s+areaTechnicians: createAreaTechniciansAdapter\(fulfillmentSupply\),\n\s+\/\/[^\n]+\n\s+acceptPlaceholderValues: acceptPlaceholderValues\(config\.runtime\.APP_ENV\),/,
  );
});
