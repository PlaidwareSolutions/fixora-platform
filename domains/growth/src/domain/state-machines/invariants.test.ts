import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  ATTRIBUTION,
  VERSION,
  after,
  at,
  audienceRead,
  campaign,
  evaluationFacts,
  observedEvent,
  recipient,
  run,
  sendFacts,
} from './fixtures.test-support.js';
import {
  CAPACITY_DEMAND_SOURCE,
  assertCampaignTypeDecided,
  assertDemandSourcePermitted,
  assertNoDeliveryDetail,
  assertSegmentAttributePermitted,
  assertVersionMutable,
  attributionFact,
  deliveryDetailFindings,
  factAfterReminder,
  sendRequestFor,
} from './invariant-rules.js';
import { evaluationStep, sendStep } from './recipient-facts.js';
import { recordConversion } from './recipient-operations.js';
import { stripComments } from './strip-comments.test-support.js';

/**
 * Growth specification section 6, one block per invariant (FIX-GROW-003 AC-2), each held so that
 * removing the rule by hand fails it (plan section 8).
 */

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return (error as AppError).code;
  }
  throw new Error('expected a refusal');
}

const root = fileURLToPath(new URL('../../', import.meta.url));
const productionSources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(name))
  .map((name) => ({ name, text: stripComments(readFileSync(`${root}${name}`, 'utf8')) }));

/** A transport or a delivery library: Growth never reaches one (invariant 1). */
const TRANSPORT =
  /\bfetch\s*\(|node:(https?|net|tls|dns|dgram)|['"](undici|axios|nodemailer|ws|twilio|@sendgrid\/[^'"]*|firebase-admin)['"]|\bWebSocket\b|@fixora\/(domain-engagement|platform-messaging|platform-notifications)/;

describe('invariant 1: Growth decides who, why and when; Engagement decides how', () => {
  test('a send request carries references only, never a channel, address, template or content', () => {
    const request = sendRequestFor(recipient('SEND_REQUESTED'), run('open'), campaign('RUNNING'));
    // FIX-GROW-004 D-4: the references and the campaign type (the WHY), as agreed with FIX-ENG-007
    expect(Object.keys(request).sort()).toEqual(
      [
        'campaignId',
        'campaignRecipientId',
        'campaignRunId',
        'campaignType',
        'propertyId',
        'recipientUserId',
      ].sort(),
    );
    expect(request.campaignType).toBe('SEASONAL_MAINTENANCE_REMINDER');
    // the run's own campaign only
    expect(() =>
      sendRequestFor(
        recipient('SEND_REQUESTED'),
        run('open'),
        campaign('RUNNING', { id: randomUUID() }),
      ),
    ).toThrow(TypeError);
    expect(deliveryDetailFindings(request)).toEqual([]);
    expect(Object.isFrozen(request)).toBe(true);
  });

  test('any delivery detail, at any depth, is GROWTH_DELIVERY_NOT_OWNED naming the key path', () => {
    for (const [value, field] of [
      [{ channel: 'EMAIL' }, 'channel'],
      [{ recipientEmail: 'a@b.c' }, 'recipientEmail'],
      [{ nested: { phoneNumber: '1' } }, 'nested.phoneNumber'],
      [{ templateKey: 'X' }, 'templateKey'],
      [{ body: 'hi' }, 'body'],
      [{ list: [{ subject: 's' }] }, 'list.0.subject'],
      [{ deliverAt: 'now' }, 'deliverAt'],
    ] as const) {
      try {
        assertNoDeliveryDetail(value);
        throw new Error('expected a refusal');
      } catch (error) {
        expect((error as AppError).code).toBe('GROWTH_DELIVERY_NOT_OWNED');
        expect((error as AppError).details).toEqual({ field });
      }
    }
    const cyclic: Record<string, unknown> = { campaignId: randomUUID() };
    cyclic.self = cyclic;
    expect(deliveryDetailFindings(cyclic)).toEqual([]);
  });

  test('no Growth source reaches a transport, Engagement or a messaging package', () => {
    expect(productionSources.length).toBeGreaterThan(20);
    for (const { name, text } of productionSources) expect(text, name).not.toMatch(TRANSPORT);
    for (const plant of [
      "await fetch('https://x')",
      "import x from 'node:https';",
      "import x from 'nodemailer';",
      "import { x } from '@fixora/domain-engagement';",
      'new WebSocket(u)',
    ]) {
      expect(plant).toMatch(TRANSPORT);
    }
  });
});

describe('invariant 2: consent, preference and suppression are checked immediately before a send', () => {
  test('the send recheck reads the instant of the read against the bound it is given', () => {
    expect(sendStep(sendFacts(), at)).toMatchObject({ operation: 'requestSend' });
    expect(sendStep(sendFacts(), after(60)).operation).toBe('rereadContact');
    expect(sendStep(sendFacts({ consentFreshness: undefined }), at)).toEqual({
      operation: 'holdSend',
      reason: 'CONSENT_FRESHNESS_UNDECIDED',
    });
  });
});

describe('invariant 3: no rule takes eligibility from AI output', () => {
  test('an AI-sourced "eligible" never makes a recipient ELIGIBLE or a send requested', () => {
    for (const origin of ['MODEL_OUTPUT', 'LLM', 'AI_SUGGESTION', 'INTELLIGENCE_SCORE']) {
      expect(
        evaluationStep(
          evaluationFacts({ audience: audienceRead({ origin, matchesAudience: true }) }),
        ),
      ).toEqual({ operation: 'suppressRecipient', reason: 'ELIGIBILITY_SOURCE_NOT_AUTHORITATIVE' });
      expect(
        sendStep(sendFacts({ contact: { ...(sendFacts().contact as object), origin } }), at),
      ).toEqual({ operation: 'suppressRecipient', reason: 'CONSENT_SOURCE_NOT_AUTHORITATIVE' });
    }
  });

  test('no rule imports an AI, model or Intelligence module', () => {
    for (const { name, text } of productionSources) {
      expect(text, name).not.toMatch(
        /@fixora\/(domain-intelligence|platform-ai)|['"][^'"]*\b(openai|anthropic|llm)\b/i,
      );
    }
  });
});

describe('invariant 4: a campaign version is immutable once a run starts', () => {
  test('a version any run names refuses change; a version no run names may change', () => {
    expect(
      code(() => {
        assertVersionMutable(VERSION, [run('fresh')]);
      }),
    ).toBe('GROWTH_CAMPAIGN_VERSION_IMMUTABLE');
    expect(
      code(() => {
        assertVersionMutable(VERSION, [
          run('fresh', { campaignVersionId: randomUUID() }),
          run('ended'),
        ]);
      }),
    ).toBe('GROWTH_CAMPAIGN_VERSION_IMMUTABLE');
    expect(() => {
      assertVersionMutable(VERSION, []);
    }).not.toThrow();
    expect(() => {
      assertVersionMutable(VERSION, [run('open', { campaignVersionId: randomUUID() })]);
    }).not.toThrow();
  });
});

describe('invariant 5: attribution is derived and never mutates transactional truth', () => {
  test('the one write is a Growth fact naming the event by reference; the event is not changed', () => {
    const event = observedEvent();
    const snapshot = { ...event, occurredAt: new Date(event.occurredAt.getTime()) };
    const fact = attributionFact(recipient('SENT'), event);
    expect(Object.keys(fact).sort()).toEqual(
      ['campaignRecipientId', 'occurredAt', 'sourceEventId', 'sourceEventType'].sort(),
    );
    expect(fact.occurredAt).not.toBe(event.occurredAt);
    expect(event).toEqual(snapshot);
    const moved = recordConversion(recipient('SENT'), event, ATTRIBUTION);
    expect(moved.transition.aggregate).toBe('CampaignRecipient');
    expect(event).toEqual(snapshot);
  });

  test('no fact for a recipient never sent', () => {
    for (const state of [
      'CANDIDATE',
      'ELIGIBLE',
      'SEND_REQUESTED',
      'SUPPRESSED',
      'FAILED',
    ] as const) {
      expect(code(() => attributionFact(recipient(state), observedEvent()))).toBe(
        'GROWTH_PRECONDITION_NOT_MET',
      );
    }
  });
});

describe('OD-W9-10 A: a fact only of what happened after the reminder was sent', () => {
  const sent = recipient('SENT');
  const event = observedEvent();
  const at = (offsetMs: number) => ({
    ...event,
    occurredAt: new Date(sent.stateChangedAt.getTime() + offsetMs),
  });

  test('before or at the same instant: no fact; after, however long after: the fact', () => {
    expect(factAfterReminder(sent, at(-1))).toBeUndefined();
    expect(factAfterReminder(sent, at(0))).toBeUndefined();
    for (const offset of [1, 3 * 365 * 24 * 60 * 60 * 1000]) {
      expect(factAfterReminder(sent, at(offset))).toEqual(attributionFact(sent, at(offset)));
    }
  });

  test('a recipient never sent is still refused', () => {
    expect(code(() => factAfterReminder(recipient('SEND_REQUESTED'), at(1)))).toBe(
      'GROWTH_PRECONDITION_NOT_MET',
    );
  });
});

describe('invariant 6: a capacity-driven campaign is refused while economics rules are undecided', () => {
  test('the capacity source is refused without economics rules; with them it is still an undecided type', () => {
    expect(
      code(() => {
        assertDemandSourcePermitted(CAPACITY_DEMAND_SOURCE);
      }),
    ).toBe('GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED');
    expect(
      code(() => {
        assertDemandSourcePermitted(CAPACITY_DEMAND_SOURCE, null);
      }),
    ).toBe('GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED');
    expect(
      code(() => {
        assertDemandSourcePermitted(CAPACITY_DEMAND_SOURCE, { policyName: 'x' });
      }),
    ).toBe('GROWTH_CAMPAIGN_TYPE_UNDECIDED');
    expect(() => {
      assertDemandSourcePermitted('STAFF_SCHEDULED');
    }).not.toThrow();
    for (const source of ['MAINTENANCE_DUE', 'WARRANTY_EXPIRING', undefined, '']) {
      expect(
        code(() => {
          assertDemandSourcePermitted(source);
        }),
      ).toBe('GROWTH_CAMPAIGN_TYPE_UNDECIDED');
    }
  });
});

describe('the founder-decided refusals as rules of their own', () => {
  test('OD-W9-04 (i): only the seasonal maintenance reminder', () => {
    expect(() => {
      assertCampaignTypeDecided('SEASONAL_MAINTENANCE_REMINDER');
    }).not.toThrow();
    for (const t of ['CAPACITY_OPPORTUNITY', 'RE_ENGAGEMENT', 'POST_JOB', null]) {
      expect(
        code(() => {
          assertCampaignTypeDecided(t);
        }),
      ).toBe('GROWTH_CAMPAIGN_TYPE_UNDECIDED');
    }
  });

  test('OD-W9-07 / OD-W9-22: allowlist, then the counsel gate', () => {
    for (const a of ['OPEN_SERVICE_REGION', 'MARKETING_CONSENT', 'COMMUNICATION_PREFERENCE']) {
      expect(() => {
        assertSegmentAttributePermitted(a);
      }).not.toThrow();
    }
    expect(
      code(() => {
        assertSegmentAttributePermitted('EQUIPMENT_TYPE');
      }),
    ).toBe('GROWTH_SEGMENT_ATTRIBUTE_GATED');
    expect(
      code(() => {
        assertSegmentAttributePermitted('PAST_SERVICE');
      }),
    ).toBe('GROWTH_SEGMENT_ATTRIBUTE_GATED');
    expect(
      code(() => {
        assertSegmentAttributePermitted('DIAGNOSIS_OUTCOME');
      }),
    ).toBe('GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED');
  });
});
