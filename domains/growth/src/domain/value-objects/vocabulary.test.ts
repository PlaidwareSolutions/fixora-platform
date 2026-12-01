import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  CAMPAIGN_STATES,
  CAMPAIGN_TYPES,
  CONSENT_CHECKED_RECIPIENT_STATES,
  GATED_SEGMENT_ATTRIBUTES,
  LIFECYCLE_STATES,
  OPERATION_AGGREGATES,
  RECIPIENT_STATES,
  REFUSED_RECIPIENT_STATES,
  SEGMENT_ATTRIBUTES,
  TRIGGER_TYPES,
  isCampaignType,
  isLifecycleStateName,
  isSegmentAttribute,
} from './vocabulary.js';

/**
 * FIX-GROW-001 decisions D-5 to D-8, D-11, D-13, D-14: the vocabularies equal their sources. The
 * state sets are parsed from Growth specification section 5; the segment allowlist from the
 * OD-W9-07 decision and the lifecycle states from OD-W9-26 option A in the Wave 9 register, so a
 * value added on one side only fails here.
 */
const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const spec = read('../../../../../docs/04-domains/10-growth.md');
const register = read('../../../../../docs/execution/wave-9/founder-decisions-needed.md');

const section = (heading: string): string => {
  const start = spec.indexOf(`\n# ${heading}`);
  const end = spec.indexOf('\n# ', start + 1);
  return spec.slice(start, end);
};
const block = /```text\n([\s\S]*?)```/.exec(section('5. State Machines'))?.[1] ?? '';
const [campaignPart, recipientPart] = block.split('Recipient:');
const tokens = (text: string | undefined): string[] => [
  ...new Set([...(text ?? '').matchAll(/\b[A-Z][A-Z_]{2,}\b/g)].map((m) => m[0])),
];
/** "open service region" -> "OPEN_SERVICE_REGION". */
const constant = (phrase: string): string =>
  phrase.replaceAll('*', '').trim().toUpperCase().replaceAll(' ', '_');
const phrases = (list: string): string[] => list.split(/, | and /).map(constant);

describe('FIX-GROW-001: the closed vocabularies', () => {
  test('the campaign states are exactly those of specification section 5', () => {
    expect(campaignPart).toContain('Campaign:');
    expect([...CAMPAIGN_STATES].sort()).toEqual(tokens(campaignPart).sort());
  });

  test('the recipient states are exactly those of specification section 5', () => {
    expect([...RECIPIENT_STATES].sort()).toEqual(tokens(recipientPart).sort());
    expect([...REFUSED_RECIPIENT_STATES]).toEqual(['SUPPRESSED', 'INELIGIBLE', 'FAILED']);
    expect([...CONSENT_CHECKED_RECIPIENT_STATES]).toEqual(['SEND_REQUESTED', 'SENT', 'CONVERTED']);
  });

  test('the segment attributes are the OD-W9-07 allowlist, and equipment type and past service are the gated two', () => {
    const decided =
      /The closed allowlist is built with (.+?) \(option/.exec(register)?.[1] ?? 'missing';
    expect([...SEGMENT_ATTRIBUTES]).toEqual(phrases(decided));
    const gated = [...decided.matchAll(/\*\*([a-z ]+)\*\*/g)].map((m) => constant(m[1] ?? ''));
    expect([...GATED_SEGMENT_ATTRIBUTES]).toEqual(gated);
    for (const refused of ['PROPERTY_ON_FILE', 'DIAGNOSIS_OUTCOME', 'HOUSEHOLD_ROLE', 'AGE']) {
      expect(isSegmentAttribute(refused), refused).toBe(false);
    }
  });

  test('the lifecycle states are OD-W9-26 option A, never a score', () => {
    const optionA =
      /### OD-W9-26[\s\S]*?\(A\) Only states derivable from registered events \(([^)]+)\)/.exec(
        register,
      )?.[1] ?? 'missing';
    expect([...LIFECYCLE_STATES]).toEqual(phrases(optionA));
    for (const refused of ['VISITOR', 'ENGAGED', 'AT_RISK', 'SCORE']) {
      expect(isLifecycleStateName(refused), refused).toBe(false);
    }
  });

  test('one campaign type and one trigger type (OD-W9-04 (i))', () => {
    expect([...CAMPAIGN_TYPES]).toEqual(['SEASONAL_MAINTENANCE_REMINDER']);
    expect([...TRIGGER_TYPES]).toEqual(['STAFF_SCHEDULED']);
    for (const refused of ['CAPACITY', 'POST_JOB', 'DIAGNOSIS_FOLLOW_UP', 'REFERRAL']) {
      expect(isCampaignType(refused), refused).toBe(false);
    }
  });

  test('the operation aggregates are the plan list', () => {
    expect([...OPERATION_AGGREGATES]).toEqual([
      'AudienceDefinition',
      'Campaign',
      'CampaignRun',
      'CampaignRecipient',
      'Attribution',
      'LifecycleState',
    ]);
  });
});
