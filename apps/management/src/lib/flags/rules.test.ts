import type { FeatureFlagRule } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  EMPTY_RULE,
  TARGET_ATTRIBUTES,
  canRollBack,
  decisionsFor,
  effectsOf,
  percentageProblem,
  reasonProblem,
  ruleText,
  rulesProblem,
  targetProblem,
  toDraft,
  toRule,
} from './rules';

describe('the feature flag rules (FIX-MGMT-006 D-4 to D-7)', () => {
  it('offers exactly the four targeting attributes: no permission, consent or safety control (AC-3)', () => {
    expect([...TARGET_ATTRIBUTES]).toEqual(['environment', 'market', 'trade', 'cohort']);
    expect(Object.keys(EMPTY_RULE).sort()).toEqual(
      ['cohort', 'enabled', 'environment', 'market', 'percentage', 'trade'].sort(),
    );
  });

  it('checks a target as the server does: empty is any, otherwise one line of at most 64', () => {
    expect(targetProblem('')).toBeUndefined();
    expect(targetProblem('austin')).toBeUndefined();
    expect(targetProblem('   ')).toBeDefined();
    expect(targetProblem('x'.repeat(64))).toBeUndefined();
    expect(targetProblem('x'.repeat(65))).toBeDefined();
    expect(targetProblem('a\nb')).toBeDefined();
  });

  it('takes a percentage only as a whole number from 0 to 100 on a rule that turns the flag on', () => {
    for (const ok of ['', '0', '5', '50', '100']) {
      expect(percentageProblem({ enabled: true, percentage: ok }), ok).toBeUndefined();
    }
    for (const bad of ['101', '-1', '5.5', '05', ' 5', 'x', '1e2']) {
      expect(percentageProblem({ enabled: true, percentage: bad }), bad).toBeDefined();
    }
    expect(percentageProblem({ enabled: false, percentage: '10' })).toBeDefined();
    expect(percentageProblem({ enabled: false, percentage: '' })).toBeUndefined();
  });

  it('names the first rule with a problem', () => {
    expect(rulesProblem([EMPTY_RULE, { ...EMPTY_RULE, market: ' ' }])).toMatch(/^Rule 2: Market/);
    expect(rulesProblem([EMPTY_RULE])).toBeUndefined();
    expect(rulesProblem(Array.from({ length: 1001 }, () => EMPTY_RULE))).toMatch(/At most 1000/);
  });

  it('checks a reason as the server does', () => {
    expect(reasonProblem('')).toBeDefined();
    expect(reasonProblem('  ')).toBeDefined();
    expect(reasonProblem('ok')).toBeUndefined();
    expect(reasonProblem('x'.repeat(1000))).toBeUndefined();
    expect(reasonProblem('x'.repeat(1001))).toBeDefined();
    expect(reasonProblem('a\tb')).toBeDefined();
  });

  it('converts a typed rule to the contract shape, leaving out empty targets, and back', () => {
    expect(toRule({ ...EMPTY_RULE, market: 'austin', percentage: '25' })).toEqual({
      target: { market: 'austin' },
      enabled: true,
      percentage: 25,
    });
    expect(toRule({ ...EMPTY_RULE, environment: 'staging', enabled: false })).toEqual({
      target: { environment: 'staging' },
      enabled: false,
    });
    expect(toRule(EMPTY_RULE)).toEqual({ target: {}, enabled: true });
    const rule = { target: { trade: 'plumbing', cohort: 'beta' }, enabled: true, percentage: 10 };
    expect(toRule(toDraft(rule))).toEqual(rule);
  });

  it('reads a rule in plain words', () => {
    expect(ruleText({ target: {}, enabled: true })).toBe('On for every request');
    expect(ruleText({ target: { market: 'austin' }, enabled: false })).toBe(
      'Off for market austin',
    );
    expect(
      ruleText({ target: { environment: 'dev', market: 'austin' }, enabled: true, percentage: 5 }),
    ).toBe('On for 5% of environment dev, market austin');
  });

  it('states what a new rule list turns on or off against the one in force, as the resolver applies it (D-5; review M-1)', () => {
    const austin = { target: { market: 'austin' } };
    const all = { target: {}, enabled: true };
    const kinds = (before: FeatureFlagRule[], after: FeatureFlagRule[]) =>
      effectsOf(before, after).effects.map((e) => e.text);
    expect(kinds([], [{ ...austin, enabled: true }])).toEqual(['Turns on for market austin.']);
    expect(kinds([{ ...austin, enabled: true }], [])).toEqual(['Turns off for market austin.']);
    expect(
      kinds(
        [{ ...austin, enabled: true, percentage: 10 }],
        [{ ...austin, enabled: true, percentage: 50 }],
      ),
    ).toEqual(['On for more of market austin: from 10% to 50%.']);
    // the same rules, or a reorder that changes no request: nothing
    expect(kinds([{ ...austin, enabled: true }], [{ ...austin, enabled: true }])).toEqual([]);
    expect(kinds([{ ...austin, enabled: true }, all], [all, { ...austin, enabled: true }])).toEqual(
      [],
    );
    // overlapping rules (the review's three cases): the broader rule decides what is not named
    expect(kinds([all], [{ ...austin, enabled: true, percentage: 10 }, all])).toEqual([
      'On for fewer of market austin: from 100% to 10%.',
    ]);
    expect(kinds([{ ...austin, enabled: false }, all], [all])).toEqual([
      'Turns on for market austin.',
    ]);
    expect(kinds([all], [{ ...austin, enabled: false }, all])).toEqual([
      'Turns off for market austin.',
    ]);
    // a reorder that changes who decides
    const off = { ...austin, enabled: false };
    expect(kinds([off, all], [all, off])).toEqual(['Turns on for market austin.']);
    // turning everything off names the requests no rule names a value of
    expect(kinds([all], [])).toEqual(['Turns off for requests no rule names a value of.']);
    // two attributes together are compared too
    const dev = { target: { environment: 'dev' }, enabled: false };
    expect(kinds([dev, { ...austin, enabled: true }], [{ ...austin, enabled: true }, dev])).toEqual(
      ['Turns on for environment dev, market austin.'],
    );
    expect(effectsOf([all], []).exact).toBe(true);
  });

  it('says when it cannot compare every kind of request', () => {
    const many = Array.from({ length: 70 }, (_, i) => ({
      target: { market: `m${String(i)}`, trade: `t${String(i)}` },
      enabled: true,
    }));
    const result = effectsOf(many, many.slice(1));
    expect(result.exact).toBe(false);
    expect(result.effects.map((e) => e.text)).toContain('Turns off for market m0, trade t0.');
  });

  it('never lets the proposer approve; the proposer may withdraw; nobody decides a decided rollout', () => {
    const open = { proposed_by: 'a', status: 'PROPOSED' as const };
    expect(decisionsFor(open, 'a')).toEqual({ approve: false, decline: true });
    expect(decisionsFor(open, 'b')).toEqual({ approve: true, decline: true });
    expect(decisionsFor(open, undefined)).toEqual({ approve: false, decline: false });
    expect(decisionsFor({ ...open, status: 'APPROVED' }, 'b')).toEqual({
      approve: false,
      decline: false,
    });
  });

  it('offers a rollback only when an earlier version exists', () => {
    expect(canRollBack(0)).toBe(false);
    expect(canRollBack(1)).toBe(false);
    expect(canRollBack(2)).toBe(true);
  });
});
