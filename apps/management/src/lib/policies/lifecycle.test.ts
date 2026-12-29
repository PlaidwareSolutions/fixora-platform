import { describe, expect, it } from 'vitest';

import {
  STEP_PERMISSION,
  activationStart,
  clockOf,
  nextBoundary,
  periodOf,
  reasonProblem,
  stateText,
  stepsFor,
  supersededBy,
} from './lifecycle';
import type { VersionSummary } from './use-policies';

const AT = '2027-01-01T00:00:00.000Z';
const version = (
  label: string,
  state: VersionSummary['state'],
  geography: VersionSummary['scope']['geography'] = {},
  from: string | null = AT,
): VersionSummary => ({
  policy_version_id: `60000000-0000-4000-8000-00000000000${label.slice(1)}`,
  policy_version: label,
  state,
  version: 1,
  scope: { geography },
  effective_from: from,
  effective_to: null,
  state_changed_at: AT,
  activated_at: null,
  retired_at: null,
});

describe('the lifecycle steps (FIX-MGMT-005 D-3; ADR-0010 PE-12)', () => {
  it('offers exactly the PE-12 steps out of each state', () => {
    expect(stepsFor('DRAFT')).toEqual(['validate', 'abandon']);
    expect(stepsFor('VALIDATED')).toEqual(['approve', 'abandon']);
    expect(stepsFor('APPROVED')).toEqual(['activate', 'abandon']);
    expect(stepsFor('ACTIVE')).toEqual(['retire']);
    expect(stepsFor('RETIRED')).toEqual([]);
  });

  it('names the Trust & Risk permission of each step; abandoning is retiring', () => {
    expect(STEP_PERMISSION).toEqual({
      validate: 'policy-version.validate',
      approve: 'policy-version.approve',
      activate: 'policy-version.activate',
      retire: 'policy-version.retire',
      abandon: 'policy-version.retire',
    });
  });

  it('an activation replaces only an open-ended active version at its scope starting no later (predecessorClose)', () => {
    const now = Date.parse(AT) - 1;
    const target = version('v3', 'APPROVED', { country: 'US' });
    const labels = (list: readonly VersionSummary[]) => list.map((v) => v.policy_version);
    const result = supersededBy(
      target,
      [
        version('v1', 'ACTIVE', { country: 'US' }, '2026-01-01T00:00:00.000Z'),
        version('v2', 'ACTIVE', {}),
        version('v4', 'ACTIVE', { country: 'US', state: 'US-TX' }),
        version('v5', 'RETIRED', { country: 'US' }),
        target,
      ],
      now,
    );
    expect(labels(result.replaced)).toEqual(['v1']);
    expect(result.conflicts).toEqual([]);
  });

  it('a predecessor already closed is not replaced; a bounded or later-starting overlap is a conflict', () => {
    const now = Date.parse(AT) - 1;
    const target = version('v4', 'APPROVED', {}, AT);
    const closed = {
      ...version('v1', 'ACTIVE', {}, '2026-01-01T00:00:00.000Z'),
      effective_to: '2026-06-01T00:00:00.000Z',
    };
    const bounded = {
      ...version('v2', 'ACTIVE', {}, '2026-07-01T00:00:00.000Z'),
      effective_to: '2027-06-01T00:00:00.000Z',
    };
    const later = version('v3', 'ACTIVE', {}, '2027-03-01T00:00:00.000Z');
    const result = supersededBy(target, [closed, bounded, later, target], now);
    expect(result.replaced).toEqual([]);
    expect(result.conflicts.map((v) => v.policy_version)).toEqual(['v2', 'v3']);
  });

  it('two open-ended predecessors cannot both be closed: both are conflicts', () => {
    const now = Date.parse(AT) - 1;
    const target = version('v3', 'APPROVED', {}, AT);
    const result = supersededBy(
      target,
      [
        version('v1', 'ACTIVE', {}, '2026-01-01T00:00:00.000Z'),
        version('v2', 'ACTIVE', {}, '2026-02-01T00:00:00.000Z'),
        target,
      ],
      now,
    );
    expect(result.replaced).toEqual([]);
    expect(result.conflicts).toHaveLength(2);
  });

  it('says "Active" only of a version that applies now', () => {
    const now = Date.parse(AT);
    const ended = {
      ...version('v1', 'ACTIVE', {}, '2026-01-01T00:00:00.000Z'),
      effective_to: AT,
    };
    expect(stateText(ended, now)).toBe('Ended');
    expect(stateText({ ...ended, state: 'RETIRED' }, now)).toBe('Retired');
    expect(stateText(version('v2', 'ACTIVE', {}, '2027-02-01T00:00:00.000Z'), now)).toBe(
      'Starts later',
    );
    expect(stateText(version('v3', 'ACTIVE', {}, null), now)).toBe('Active');
    expect(stateText(version('v4', 'DRAFT', {}, '2027-02-01T00:00:00.000Z'), now)).toBe('Draft');
  });

  it('a device a little behind the server still tells a version just activated, and the one it replaced, right', () => {
    const device = Date.parse(AT);
    const justNow = '2027-01-01T00:00:02.000Z';
    const replaced = {
      ...version('v1', 'ACTIVE', {}, '2026-01-01T00:00:00.000Z'),
      effective_to: justNow,
    };
    const activated = { ...version('v2', 'ACTIVE', {}, justNow), activated_at: justNow };
    const now = clockOf([replaced, activated], device);
    expect(now).toBe(Date.parse(justNow));
    expect(stateText(activated, now)).toBe('Active');
    expect(stateText(replaced, now)).toBe('Ended');
    // a device that is not behind is believed
    expect(clockOf([replaced, activated], device + 60_000)).toBe(device + 60_000);
  });

  it('a version replaced before it began never applied: it does not "start later"', () => {
    const start = '2027-02-01T00:00:00.000Z';
    const empty = { ...version('v2', 'ACTIVE', {}, start), effective_to: start };
    for (const now of [Date.parse(AT), Date.parse('2027-03-01T00:00:00.000Z')]) {
      expect(periodOf(empty, now)).toBe('never');
      expect(stateText(empty, now)).toBe('Never applied');
    }
  });

  it('the next boundary is the nearest start or end still to come of an activated version', () => {
    const now = Date.parse(AT);
    const ending = {
      ...version('v1', 'ACTIVE', {}, '2026-01-01T00:00:00.000Z'),
      effective_to: '2027-03-01T00:00:00.000Z',
    };
    const starting = version('v2', 'ACTIVE', {}, '2027-02-01T00:00:00.000Z');
    const draft = version('v3', 'DRAFT', {}, '2027-01-02T00:00:00.000Z');
    expect(nextBoundary([ending, starting, draft], now)).toBe(
      Date.parse('2027-02-01T00:00:00.000Z'),
    );
    expect(nextBoundary([ending], now)).toBe(Date.parse('2027-03-01T00:00:00.000Z'));
    expect(nextBoundary([version('v4', 'ACTIVE'), draft], now)).toBeUndefined();
  });

  it('tells an ended, a future and an in-force period apart (PE-4)', () => {
    const now = Date.parse(AT);
    expect(
      periodOf(
        { ...version('v1', 'ACTIVE', {}, '2026-01-01T00:00:00.000Z'), effective_to: AT },
        now,
      ),
    ).toBe('ended');
    expect(periodOf(version('v1', 'ACTIVE', {}, '2027-02-01T00:00:00.000Z'), now)).toBe(
      'not_started',
    );
    expect(periodOf(version('v1', 'ACTIVE', {}, AT), now)).toBe('in_force');
  });

  it('an end not after the start is caught before activation', () => {
    const now = Date.parse(AT) - 1;
    expect(
      activationStart({ ...version('v2', 'APPROVED', {}, AT), effective_to: AT }, now)
        .endNotAfterStart,
    ).toBe(true);
    expect(
      activationStart(
        { ...version('v2', 'APPROVED', {}, null), effective_to: '2026-01-01T00:00:00.000Z' },
        now,
      ).endNotAfterStart,
    ).toBe(true);
    expect(activationStart(version('v2', 'APPROVED', {}, AT), now).endNotAfterStart).toBe(false);
  });

  it('a stored start in the past is back-dated; none stored starts at activation', () => {
    const now = Date.parse(AT);
    expect(activationStart(version('v2', 'APPROVED', {}, AT), now + 1)).toMatchObject({
      from: AT,
      backDated: true,
    });
    expect(activationStart(version('v2', 'APPROVED', {}, AT), now).backDated).toBe(false);
    expect(activationStart(version('v2', 'APPROVED', {}, null), now)).toMatchObject({
      from: null,
      backDated: false,
    });
  });

  it("holds the reason to the route's bounds", () => {
    expect(reasonProblem('')).toBe('Give a reason.');
    expect(reasonProblem('   ')).toBe('Give a reason.');
    expect(reasonProblem('x'.repeat(1001))).toMatch(/1,000/);
    expect(reasonProblem('a\nb')).toMatch(/control/);
    expect(reasonProblem('x'.repeat(1000))).toBeUndefined();
  });
});
