import { describe, expect, test } from 'vitest';

import {
  ELIGIBILITY_RULE_REASONS,
  createCandidatePool,
} from '@fixora/domain-marketplace-fulfillment/application';
import { ELIGIBILITY_REASONS } from '@fixora/domain-marketplace-supply';

import {
  createCandidatePoolAdapter,
  createEligibilitySources,
  createFulfillmentPolicyAdapter,
} from './fulfillment.js';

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
};

const facts = (over: Record<string, unknown> = {}) => ({
  technicianId: T,
  contractorId: C,
  status: 'ACTIVE',
  skillIds: [SKILL],
  credentials: [{ credentialCode: 'LICENSE_X', status: 'VERIFIED', expiresAt: FUTURE }],
  zones: [{ tradeId: null, serviceRegionId: REGION, postalCode: null }],
  availability: [
    { startsAt: new Date('2026-11-12T09:00:00Z'), endsAt: new Date('2026-11-12T17:00:00Z') },
  ],
  ...over,
});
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
    facts?: unknown;
    requirements?: unknown;
    block?: 'CLEAR' | 'BLOCKED' | 'UNKNOWN' | Error;
    regionKnown?: boolean | Error;
    clock?: () => Date;
  } = {},
) {
  const clock = over.clock ?? (() => NOW);
  return createCandidatePoolAdapter({
    supply: {
      techniciansForTrade: () =>
        Promise.resolve({ tradeId: TRADE_ID, skillIds: [SKILL], technicianIds: [T] }),
      technicianEligibilityFacts: () =>
        Promise.resolve(('facts' in over ? over.facts : facts()) as never),
    },
    requirements: {
      requirementsFor: () => Promise.resolve((over.requirements ?? requirementSet) as never),
    },
    blocks: {
      stateOf: () => {
        const block = over.block ?? 'CLEAR';
        return block instanceof Error
          ? Promise.reject(block)
          : Promise.resolve({ state: block } as never);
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

describe('the Fulfillment candidate-pool adapter (the single assembly point)', () => {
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
  ])('%s is a hard block, whatever the other answers say', async (_name, over, block) => {
    const [one] = await adapter({ facts: facts(over) }).assess(REQ);
    expect(one?.finding.outcome).toBe('INELIGIBLE');
    expect(one?.finding.blocks).toContain(block);
  });

  test('an active block, an unreadable block state and a missing requirement set are refusals', async () => {
    for (const over of [
      { block: 'BLOCKED' as const },
      { block: 'UNKNOWN' as const },
      { block: new Error('down') },
      { requirements: { kind: 'NO_REQUIREMENT_SET', reason: 'NO_ACTIVE_POLICY' } },
      { requirements: Promise.reject(new Error('x')).catch(() => null) },
    ]) {
      const [one] = await adapter(over).assess(REQ);
      expect(one?.finding.outcome, JSON.stringify(Object.keys(over))).toBe('INELIGIBLE');
      expect(one?.finding.blocks).toContain('POLICY');
    }
  });

  test('a ZIP-only zone with the request ZIP covers it; a region the source cannot confirm does not', async () => {
    const zip = facts({ zones: [{ tradeId: null, serviceRegionId: null, postalCode: '77406' }] });
    expect(
      (await adapter({ facts: zip, regionKnown: new Error('down') }).assess(REQ))[0]?.finding
        .outcome,
    ).toBe('ELIGIBLE');
    const region = await adapter({ regionKnown: new Error('down') }).assess(REQ);
    expect(region[0]?.finding.blocks).toContain('ZONE');
  });

  test('a technician Supply does not know is null for assessOne and absent from assess', async () => {
    expect(await adapter({ facts: null }).assessOne(REQ, T)).toBeNull();
    expect(await adapter({ facts: null }).assess(REQ)).toEqual([]);
  });

  test('evaluatedAt is read after the reads: the clock is asked after Supply answers', async () => {
    let calls = 0;
    const [one] = await adapter({
      clock: () => {
        calls += 1;
        return new Date(NOW.getTime() + calls * 1000);
      },
    }).assess(REQ);
    // one clock read feeds the rule, a later one stamps the finding
    expect(one?.finding.evaluatedAt.getTime()).toBeGreaterThan(NOW.getTime() + 1000);
  });

  test('a failing Supply read rejects (the command treats it as unavailable)', async () => {
    const failing = createCandidatePoolAdapter({
      supply: {
        techniciansForTrade: () => Promise.reject(new Error('down')),
        technicianEligibilityFacts: () => Promise.resolve(null),
      },
      requirements: { requirementsFor: () => Promise.resolve({} as never) },
      blocks: { stateOf: () => Promise.resolve({ state: 'CLEAR' } as never) },
      regionKnown: () => Promise.resolve(true),
      listLimit: 10,
    });
    await expect(failing.assess(REQ)).rejects.toThrow('down');
  });
});

describe('FIX-FUL-009 D-1: the one assembly, composed through the forwarding sources', () => {
  test("the rule's reasons Fulfillment maps are exactly Supply's (no reason maps to nothing)", () => {
    expect([...ELIGIBILITY_RULE_REASONS].sort()).toEqual([...ELIGIBILITY_REASONS].sort());
  });

  test('a rejecting requirement-set read is a refusal, never a pass', async () => {
    const pool = createCandidatePoolAdapter({
      supply: {
        techniciansForTrade: () =>
          Promise.resolve({ tradeId: TRADE_ID, skillIds: [SKILL], technicianIds: [T] }),
        technicianEligibilityFacts: () => Promise.resolve(facts() as never),
      },
      requirements: { requirementsFor: () => Promise.reject(new Error('down')) },
      blocks: { stateOf: () => Promise.resolve({ state: 'CLEAR' } as never) },
      regionKnown: () => Promise.resolve(true),
      clock: () => NOW,
      listLimit: 10,
    });
    const [one] = await pool.assess(REQ);
    expect(one?.finding).toMatchObject({ outcome: 'INELIGIBLE', blocks: ['POLICY'] });
  });

  test('a rule answering a reason outside the vocabulary is a POLICY refusal, never ignored', async () => {
    const sources = createEligibilitySources({
      supply: {
        techniciansForTrade: () =>
          Promise.resolve({ tradeId: TRADE_ID, skillIds: [SKILL], technicianIds: [T] }),
        technicianEligibilityFacts: () => Promise.resolve(facts() as never),
      },
      requirements: { requirementsFor: () => Promise.resolve(requirementSet as never) },
      blocks: { stateOf: () => Promise.resolve({ state: 'CLEAR' } as never) },
      regionKnown: () => Promise.resolve(true),
    });
    const pool = createCandidatePool(
      { ...sources, evaluate: () => ({ reasons: ['A_NEW_REASON' as never] }) },
      { clock: () => NOW, listLimit: 10 },
    );
    const [one] = await pool.assess(REQ);
    expect(one?.finding).toMatchObject({ outcome: 'INELIGIBLE', blocks: ['POLICY'] });
  });

  test('assessOne reads the technician live at the decision: a skill removed since is a TRADE block', async () => {
    let skillIds = [SKILL];
    const pool = createCandidatePoolAdapter({
      supply: {
        techniciansForTrade: () =>
          Promise.resolve({ tradeId: TRADE_ID, skillIds: [SKILL], technicianIds: [T] }),
        technicianEligibilityFacts: () => Promise.resolve(facts({ skillIds }) as never),
      },
      requirements: { requirementsFor: () => Promise.resolve(requirementSet as never) },
      blocks: { stateOf: () => Promise.resolve({ state: 'CLEAR' } as never) },
      regionKnown: () => Promise.resolve(true),
      clock: () => NOW,
      listLimit: 10,
    });
    expect((await pool.assessOne(REQ, T))?.finding.outcome).toBe('ELIGIBLE');
    skillIds = [];
    expect((await pool.assessOne(REQ, T))?.finding.blocks).toContain('TRADE');
  });

  test('a list limit that is not a positive integer is a programming error', () => {
    expect(() =>
      createCandidatePoolAdapter({
        supply: {
          techniciansForTrade: () => Promise.resolve(null),
          technicianEligibilityFacts: () => Promise.resolve(null),
        },
        requirements: { requirementsFor: () => Promise.resolve(null as never) },
        blocks: { stateOf: () => Promise.resolve({ state: 'CLEAR' } as never) },
        regionKnown: () => Promise.resolve(true),
        listLimit: 0,
      }),
    ).toThrow(TypeError);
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
