import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  DELIVERY_CHANNELS,
  NOTIFICATION_STATES,
  OPERATION_AGGREGATES,
  REFERRAL_STATES,
  REFERRAL_STATES_NOT_BUILT,
  REVIEW_STATES,
  REVIEW_STATES_NOT_APPLICABLE,
  isDeliveryChannel,
  isNotificationState,
  isOperationAggregate,
  isReferralState,
  isReviewState,
} from './vocabulary.js';
import { isReferralReference, referralReferenceOf } from './referral-reference.js';

const repositoryRoot = new URL('../../../../../', import.meta.url);
const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, repositoryRoot)), 'utf8');
const specification = read('docs/04-domains/09-engagement.md');
const round19 = read('docs/01-business/founder-decisions/founder-round-19.md');
const round27 = read('docs/01-business/founder-decisions/founder-round-27.md');

/** The upper-case state names of one entity in the code block of specification section 5. */
function section5States(entity: 'Notification' | 'Review' | 'Referral'): string[] {
  const section = specification.slice(
    specification.indexOf('# 5. State Machines'),
    specification.indexOf('# 6. Non-Negotiable Invariants'),
  );
  const block = section.slice(section.indexOf('```text') + 7, section.lastIndexOf('```'));
  const parts = block.split(/^(Notification|Review|Referral):$/m);
  const body = parts[parts.indexOf(entity) + 1] ?? '';
  return [...new Set(body.split(/[^A-Z_]+/).filter((token) => /^[A-Z][A-Z_]+$/.test(token)))];
}

describe('the closed vocabularies (FIX-ENG-001 D-4, D-9, D-15)', () => {
  test('the notification states equal the Notification machine of specification section 5, no more and no fewer', () => {
    const states = section5States('Notification');
    expect(states).toHaveLength(7);
    expect([...NOTIFICATION_STATES].sort()).toEqual(states.sort());
  });

  test('the review states are the section 5 Review states minus exactly MODERATED and PUBLISHED (OD-W7-06 option A)', () => {
    const states = section5States('Review');
    expect(states.sort()).toEqual([...REVIEW_STATES, ...REVIEW_STATES_NOT_APPLICABLE].sort());
    expect([...REVIEW_STATES]).toEqual(['REQUESTED', 'SUBMITTED']);
    expect([...REVIEW_STATES_NOT_APPLICABLE]).toEqual(['MODERATED', 'PUBLISHED']);
    // the founder's words that make them not applicable
    expect(round19).toContain('nothing published');
    expect(specification).toContain('MODERATED/PUBLISHED where applicable');
  });

  test('the channels are in-app and email only, as founder round 19 decided (OD-W7-03)', () => {
    expect([...DELIVERY_CHANNELS]).toEqual(['IN_APP', 'EMAIL']);
    expect(round19).toContain('**OD-W7-03, channels: in-app plus email.**');
    expect(round19).toContain('No text messages and no phone push in Wave 7.');
    for (const channel of DELIVERY_CHANNELS) expect(channel).not.toMatch(/SMS|PUSH|PHONE|TEXT/);
  });

  test('the referral states are the section 5 Referral states minus exactly QUALIFIED and EXPIRED (FIX-ENG-008 D-3; OD-W9-09 option B)', () => {
    const states = section5States('Referral');
    expect(states.sort()).toEqual([...REFERRAL_STATES, ...REFERRAL_STATES_NOT_BUILT].sort());
    expect([...REFERRAL_STATES]).toEqual(['CREATED', 'SHARED', 'ATTRIBUTED']);
    expect([...REFERRAL_STATES_NOT_BUILT]).toEqual(['QUALIFIED', 'EXPIRED']);
    // the founder's words that leave them unbuilt
    expect(round27).toContain('OD-W9-09');
    for (const state of REFERRAL_STATES_NOT_BUILT) expect(isReferralState(state)).toBe(false);
  });

  test('a referral reference is 27 base64url characters from 20 bytes, and nothing else passes (FIX-ENG-008 D-2)', () => {
    const reference = referralReferenceOf(new Uint8Array(20).fill(255));
    expect(reference).toBe('_'.repeat(26) + '8');
    expect(isReferralReference(reference)).toBe(true);
    for (const bad of [
      '',
      'A'.repeat(26),
      'A'.repeat(28),
      `${'A'.repeat(26)}=`,
      `${'A'.repeat(26)}+`,
      `${'A'.repeat(26)} `,
      `${'A'.repeat(27)}\n`,
      27,
      null,
      undefined,
    ]) {
      expect(isReferralReference(bad), String(bad)).toBe(false);
    }
    expect(() => referralReferenceOf(new Uint8Array(19))).toThrow(TypeError);
    expect(() => referralReferenceOf([1, 2, 3] as unknown as Uint8Array)).toThrow(TypeError);
  });

  test('every list is unique and its guard accepts exactly its members', () => {
    const lists = [
      [NOTIFICATION_STATES, isNotificationState],
      [REVIEW_STATES, isReviewState],
      [DELIVERY_CHANNELS, isDeliveryChannel],
      [OPERATION_AGGREGATES, isOperationAggregate],
    ] as const;
    for (const [values, guard] of lists) {
      expect(new Set(values).size).toBe(values.length);
      expect(Object.isFrozen(values)).toBe(true);
      for (const value of values) expect(guard(value)).toBe(true);
      expect(guard('NOT_A_MEMBER')).toBe(false);
      expect(guard(undefined)).toBe(false);
    }
    expect(isReviewState('PUBLISHED')).toBe(false);
    expect(isDeliveryChannel('SMS')).toBe(false);
  });
});
