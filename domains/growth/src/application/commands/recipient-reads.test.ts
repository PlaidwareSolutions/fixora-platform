import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import type {
  CampaignRecipient,
  CampaignVersionContents,
  Segment,
} from '../../domain/aggregates/model.js';
import type { GrowthPorts, MarketingContactFacts } from '../ports/ports.js';
import { readAudience, readContact, readFrequency } from './recipient-reads.js';

/**
 * FIX-GROW-002 plan D-10 to D-12, hermetic: the recipient reads build an owning-domain read only
 * from a port's answer in this call, and every failure, unknown shape or unsupported criterion is
 * unknown (and so suppresses, specification section 17).
 */
const at = new Date('2026-12-01T12:00:00.000Z');
const clock = () => at;
const REGION = '5a1d3c2e-0b4f-4e6a-8c7d-000000000001';

const recipient: CampaignRecipient = {
  id: '11111111-1111-4111-8111-111111111111',
  campaignRunId: '22222222-2222-4222-8222-222222222222',
  recipientUserId: '33333333-3333-4333-8333-333333333333',
  propertyId: '44444444-4444-4444-8444-444444444444',
  state: 'CANDIDATE',
  stateChangedAt: at,
  reasonCode: null,
  consentCheckedAt: null,
  createdAt: at,
  updatedAt: at,
};

const contents = (rules: Partial<CampaignVersionContents> = {}): CampaignVersionContents => ({
  version: {
    id: '55555555-5555-4555-8555-555555555555',
    campaignId: '66666666-6666-4666-8666-666666666666',
    versionNumber: 1,
    audienceDefinitionId: '77777777-7777-4777-8777-777777777777',
    createdAt: at,
    updatedAt: at,
  },
  trigger: null,
  eligibilityRules: [],
  suppressionRules: [],
  ...rules,
});

const segment = (attribute: Segment['attribute'], attributeValue: string | null): Segment => ({
  id: '88888888-8888-4888-8888-888888888888',
  audienceDefinitionId: '77777777-7777-4777-8777-777777777777',
  attribute,
  attributeValue,
  createdAt: at,
});

const RULE = {
  id: '99999999-9999-4999-8999-999999999999',
  campaignVersionId: '55555555-5555-4555-8555-555555555555',
  ruleCode: 'PROBE',
  createdAt: at,
};

function ports(answers: {
  contact?: (channel: string) => Promise<MarketingContactFacts>;
  region?: () => Promise<unknown>;
  frequency?: () => Promise<unknown>;
}): GrowthPorts {
  const never = () => Promise.reject(new Error('not scripted'));
  return {
    contact: { readMarketingContact: (_u, c) => (answers.contact ?? never)(c) },
    region: { readPropertyRegion: () => (answers.region ?? never)() as never },
    frequency: { evaluateFrequency: () => (answers.frequency ?? never)() as never },
    staffGrants: { lockApproverGrant: never, proposerStillEligible: never },
  };
}

const granted = () => Promise.resolve({ consent: 'GRANTED', preference: 'ENABLED' } as const);
const inRegion = () =>
  Promise.resolve({ serviceRegionId: REGION, regionOpen: true, archived: false });

describe('readAudience', () => {
  const region = [segment('OPEN_SERVICE_REGION', REGION)];

  test('a property in the open region matches; another region does not', async () => {
    expect(
      await readAudience(ports({ region: inRegion }), recipient, contents(), region, clock),
    ).toEqual({ origin: 'OWNING_DOMAIN_READ', readAt: at, matchesAudience: true });
    const elsewhere = () =>
      Promise.resolve({ serviceRegionId: null, regionOpen: false, archived: false });
    expect(
      await readAudience(ports({ region: elsewhere }), recipient, contents(), region, clock),
    ).toMatchObject({ matchesAudience: false });
  });

  test('an archived property or a closed region is a definite non-match', async () => {
    for (const facts of [
      { serviceRegionId: REGION, regionOpen: true, archived: true },
      { serviceRegionId: REGION, regionOpen: false, archived: false },
    ]) {
      const read = await readAudience(
        ports({ region: () => Promise.resolve(facts) }),
        recipient,
        contents(),
        region,
        clock,
      );
      expect(read).toMatchObject({ matchesAudience: false });
    }
  });

  test('unknown: a failed read, an unknown property, no property, an odd shape', async () => {
    const cases: [GrowthPorts, CampaignRecipient][] = [
      [ports({ region: () => Promise.reject(new Error('down')) }), recipient],
      [ports({ region: () => Promise.resolve(undefined) }), recipient],
      [ports({ region: inRegion }), { ...recipient, propertyId: null }],
      [ports({ region: () => Promise.resolve({ archived: 'no' }) }), recipient],
    ];
    for (const [p, r] of cases) {
      expect(await readAudience(p, r, contents(), region, clock)).toBeUndefined();
    }
  });

  test('unknown: no segment, an eligibility rule (no vocabulary), a gated attribute', async () => {
    const p = ports({ region: inRegion });
    expect(await readAudience(p, recipient, contents(), [], clock)).toBeUndefined();
    expect(
      await readAudience(p, recipient, contents({ eligibilityRules: [RULE] }), region, clock),
    ).toBeUndefined();
    expect(
      await readAudience(
        p,
        recipient,
        contents(),
        [...region, segment('EQUIPMENT_TYPE', 'FURNACE')],
        clock,
      ),
    ).toBeUndefined();
  });
});

describe('readContact', () => {
  const inApp = [segment('COMMUNICATION_PREFERENCE', 'IN_APP')];

  test('the channel comes from the preference segment, lowercased', async () => {
    const asked: string[] = [];
    const read = await readContact(
      ports({
        contact: (c) => {
          asked.push(c);
          return granted();
        },
      }),
      recipient,
      contents(),
      inApp,
      clock,
    );
    expect(asked).toEqual(['in_app']);
    expect(read).toEqual({
      origin: 'OWNING_DOMAIN_READ',
      readAt: at,
      marketingConsent: 'GRANTED',
      preference: 'ALLOWED',
      suppressed: false,
    });
  });

  test('a disabled or unset preference on any channel is opted out', async () => {
    const twoChannels = [...inApp, segment('COMMUNICATION_PREFERENCE', 'EMAIL')];
    const read = await readContact(
      ports({
        contact: (c) =>
          Promise.resolve({
            consent: 'GRANTED',
            preference: c === 'email' ? 'NOT_SET' : 'ENABLED',
          }),
      }),
      recipient,
      contents(),
      twoChannels,
      clock,
    );
    expect(read).toMatchObject({ preference: 'OPTED_OUT' });
  });

  test('unknown: no channel, a suppression rule, a failure, an odd shape, mixed consents', async () => {
    const twoChannels = [...inApp, segment('COMMUNICATION_PREFERENCE', 'EMAIL')];
    const mixed = (c: string) =>
      Promise.resolve({
        consent: c === 'email' ? 'NOT_GRANTED' : 'GRANTED',
        preference: 'ENABLED',
      } as const);
    const cases: [GrowthPorts, CampaignVersionContents, readonly Segment[]][] = [
      [ports({ contact: granted }), contents(), [segment('MARKETING_CONSENT', null)]],
      [ports({ contact: granted }), contents({ suppressionRules: [RULE] }), inApp],
      [ports({ contact: () => Promise.reject(new Error('down')) }), contents(), inApp],
      [
        ports({
          contact: () => Promise.resolve({ consent: 'YES', preference: 'ENABLED' } as never),
        }),
        contents(),
        inApp,
      ],
      [
        ports({
          contact: () => Promise.resolve({ consent: 'GRANTED', preference: 'ON' } as never),
        }),
        contents(),
        inApp,
      ],
      [ports({ contact: mixed }), contents(), twoChannels],
    ];
    for (const [p, c, s] of cases) {
      expect(await readContact(p, recipient, c, s, clock)).toBeUndefined();
    }
  });
});

describe('readFrequency (OD-W9-05)', () => {
  const actor = { type: 'system', actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } as const;
  const read = (answer: () => Promise<unknown>) =>
    readFrequency(ports({ frequency: answer }), recipient, actor, 'op', clock);

  test('undecided is no decision (suppressed as undecided), recorded as UNDECIDED', async () => {
    const r = await read(() => Promise.resolve({ kind: 'UNDECIDED' }));
    expect(r.decision).toBeUndefined();
    expect(r.record).toMatchObject({
      policy_name: 'growth.promotional-frequency',
      decision: 'UNDECIDED',
    });
  });

  test('a decided answer carries its version; anything else is the unknown marker', async () => {
    const decided = {
      kind: 'DECIDED',
      decision: 'PERMIT',
      policyName: 'growth.promotional-frequency',
      policyVersion: 3,
      decisionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    };
    expect((await read(() => Promise.resolve(decided))).decision).toEqual({
      policyName: 'growth.promotional-frequency',
      policyVersion: 3,
      decision: 'PERMIT',
    });
    for (const odd of [
      { ...decided, decision: 'MAYBE' },
      { ...decided, policyVersion: 0 },
      { ...decided, policyVersion: 1.5 },
      { kind: 'OTHER' },
      null,
    ]) {
      const r = await read(() => Promise.resolve(odd));
      expect(r.decision).toEqual({ unknown: true });
      expect(r.record.decision).toBe('UNKNOWN');
    }
    expect((await read(() => Promise.reject(new Error('down')))).record.decision).toBe('UNKNOWN');
  });
});

describe('the authoritative-read origin', () => {
  test('only recipient-reads.ts builds an OWNING_DOMAIN_READ among the application sources', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.test-support.ts'),
    );
    const builders = files.filter((f) => {
      const text = readFileSync(join(root, f), 'utf8');
      return /AUTHORITATIVE_READ|OWNING_DOMAIN_READ/.test(text);
    });
    expect(builders).toEqual([join('commands', 'recipient-reads.ts')]);
  });
});
