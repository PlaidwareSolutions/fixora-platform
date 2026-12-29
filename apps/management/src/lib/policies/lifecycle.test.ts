import { describe, expect, it } from 'vitest';

import {
  STEP_PERMISSION,
  activationStart,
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
    // activated a moment ago by a server whose clock is ahead of this device's
    const justNow = '2027-01-01T00:00:02.000Z';
    expect(stateText({ ...version('v5', 'ACTIVE', {}, justNow), activated_at: justNow }, now)).toBe(
      'Active',
    );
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
