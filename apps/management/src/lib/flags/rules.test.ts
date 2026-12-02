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

  it('states what a new rule list turns on or off against the one in force (D-5)', () => {
    const austin = { target: { market: 'austin' } };
    expect(effectsOf([], [{ ...austin, enabled: true }]).map((e) => e.kind)).toEqual(['on']);
    expect(effectsOf([{ ...austin, enabled: true }], []).map((e) => e.kind)).toEqual(['off']);
    expect(
      effectsOf(
        [{ ...austin, enabled: true, percentage: 10 }],
        [{ ...austin, enabled: true, percentage: 50 }],
      )[0],
    ).toEqual({ kind: 'more', text: 'On for more of market austin: from 10% to 50%.' });
    expect(
      effectsOf([{ ...austin, enabled: true }], [{ ...austin, enabled: true, percentage: 20 }])[0]
        ?.kind,
    ).toBe('less');
    expect(
      effectsOf([{ ...austin, enabled: true }], [{ ...austin, enabled: false }])[0]?.kind,
    ).toBe('off');
    // the same rules: nothing
    expect(effectsOf([{ ...austin, enabled: true }], [{ ...austin, enabled: true }])).toEqual([]);
    // only the first rule of a target decides
    expect(
      effectsOf(
        [{ ...austin, enabled: false }],
        [
          { ...austin, enabled: false },
          { ...austin, enabled: true },
        ],
      ),
    ).toEqual([]);
    // a reorder is reported: the first match wins
    const all = { target: {}, enabled: true };
    const off = { ...austin, enabled: false };
    expect(effectsOf([off, all], [all, off]).map((e) => e.kind)).toEqual(['moved', 'moved']);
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
