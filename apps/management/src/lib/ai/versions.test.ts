import type { AiRolloutResponse, AiVersionListResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  changeLines,
  changeOf,
  contentProblem,
  decisionsFor,
  evidenceProblem,
  modelProblem,
  nameSet,
  pendingOf,
  proposedSet,
  providerOf,
  reasonProblem,
  rollbackTargets,
  rolloutProblem,
  stillCurrent,
} from './versions';

const AT = '2026-11-20T09:00:00.000Z';
const SUM = 'abcdef0123456789'.repeat(4);
const versions: AiVersionListResponse = {
  models: [
    {
      model_version_id: 'm1',
      provider_key: 'prov',
      model_key: 'mod',
      version_label: 'L1',
      created_at: AT,
    },
    {
      model_version_id: 'm2',
      provider_key: 'prov',
      model_key: 'mod',
      version_label: 'L2',
      created_at: AT,
    },
  ],
  prompts: [
    {
      prompt_version_id: 'p1',
      prompt_key: 'analysis',
      version_number: 1,
      content_checksum: SUM,
      created_at: AT,
    },
    {
      prompt_version_id: 'p2',
      prompt_key: 'analysis',
      version_number: 2,
      content_checksum: SUM,
      created_at: AT,
    },
  ],
  rules: [
    {
      rule_version_id: 'r1',
      rule_key: 'safety',
      version_number: 1,
      content_checksum: SUM,
      created_at: AT,
    },
    {
      rule_version_id: 'r2',
      rule_key: 'safety',
      version_number: 2,
      content_checksum: SUM,
      created_at: AT,
    },
  ],
};

const rollout = (over: Partial<AiRolloutResponse>): AiRolloutResponse => ({
  ai_rollout_id: 'x',
  environment: 'staging',
  purpose: 'DIAGNOSIS',
  kind: 'ROLLOUT',
  status: 'SUPERSEDED',
  model_version_id: 'm1',
  prompt_version_id: 'p1',
  rule_version_id: 'r1',
  base_rollout_id: null,
  rollback_of_rollout_id: null,
  evidence_reference: 'EVAL-1',
  proposed_by: 'alice',
  proposed_at: AT,
  decided_by: 'bob',
  decided_at: AT,
  superseded_at: AT,
  version: 3,
  ...over,
});
const active = rollout({
  ai_rollout_id: 'act',
  status: 'ACTIVE',
  prompt_version_id: 'p2',
  superseded_at: null,
});

describe('the AI version rules (FIX-MGMT-007 D-4 to D-10)', () => {
  it('names a set by what the server holds, never by content; an unlisted id is said to be so (D-4)', () => {
    expect(nameSet(active, versions)).toEqual({
      model: 'prov / mod, label L1',
      prompt: 'analysis version 2 (checksum abcdef012345…)',
      rule: 'safety version 1 (checksum abcdef012345…)',
      provider: 'prov',
    });
    const unknown = nameSet(
      { model_version_id: '0123456789ab', prompt_version_id: 'p1', rule_version_id: 'r1' },
      versions,
    );
    expect(unknown.model).toBe(
      'version 01234567… (not among the 100 newest registered, so only its id is known)',
    );
    expect(unknown.provider).toBeUndefined();
  });

  it('states what changes and what stays, one line per kind (D-5)', () => {
    const next = proposedSet(active, { promptVersionId: 'p2', ruleVersionId: 'r2' });
    expect(next.model_version_id).toBe('m1');
    expect(changeOf(active, next)).toEqual({ model: false, prompt: false, rule: true });
    expect(changeLines(active, next, versions).map((line) => line.text)).toEqual([
      'Model stays: prov / mod, label L1.',
      'Prompt stays: analysis version 2 (checksum abcdef012345…).',
      'Safety and decision rules changes: from safety version 1 (checksum abcdef012345…) to safety version 2 (checksum abcdef012345…).',
    ]);
  });

  it('the proposed set always carries the model that runs: the model is never chosen (AC-3, B2)', () => {
    for (const promptVersionId of ['p1', 'p2']) {
      for (const ruleVersionId of ['r1', 'r2']) {
        expect(proposedSet(active, { promptVersionId, ruleVersionId }).model_version_id).toBe('m1');
      }
    }
  });

  it('a rollout needs registered versions and a change', () => {
    const check = (promptVersionId: string, ruleVersionId: string) =>
      rolloutProblem(active, { promptVersionId, ruleVersionId }, versions);
    expect(check('p2', 'r1')).toMatch(/running now/);
    expect(check('p1', 'r1')).toBeUndefined();
    expect(check('p2', 'r2')).toBeUndefined();
    expect(check('nope', 'r2')).toBe('Choose a registered prompt version.');
    // what runs stays a valid choice when it is not among the versions read (review M-1)
    const old = { ...active, prompt_version_id: 'p-old' };
    expect(
      rolloutProblem(old, { promptVersionId: 'p-old', ruleVersionId: 'r2' }, versions),
    ).toBeUndefined();
    expect(reasonProblem('a\u0085b')).toBeDefined();
    expect(check('p1', 'nope')).toBe('Choose a registered rule version.');
  });

  it('checks the reason and the evidence reference as the server does (D-7)', () => {
    expect(reasonProblem('')).toBeDefined();
    expect(reasonProblem('   ')).toBeDefined();
    expect(reasonProblem('ok')).toBeUndefined();
    expect(reasonProblem('x'.repeat(1001))).toBeDefined();
    expect(reasonProblem('a\nb')).toBeDefined();
    for (const ok of ['EVAL-123', 'docs/evals/2026-12.md', 'T#4', 'a']) {
      expect(evidenceProblem(ok), ok).toBeUndefined();
    }
    for (const bad of ['', 'has space', '-lead', 'x'.repeat(201), 'ünï']) {
      expect(evidenceProblem(bad), bad).toBeDefined();
    }
  });

  it('a rollback returns only to a replaced rollout with the same model and another prompt or rule (D-8)', () => {
    const rollouts = [
      active,
      rollout({ ai_rollout_id: 'pending', status: 'PROPOSED' }),
      rollout({ ai_rollout_id: 'declined', status: 'DECLINED' }),
      rollout({ ai_rollout_id: 'same', prompt_version_id: 'p2' }),
      rollout({ ai_rollout_id: 'other-model', model_version_id: 'm2' }),
      rollout({ ai_rollout_id: 'good' }),
    ];
    expect(rollbackTargets(rollouts, active).map((r) => r.ai_rollout_id)).toEqual(['good']);
    expect(pendingOf(rollouts)?.ai_rollout_id).toBe('pending');
    expect(pendingOf([active])).toBeUndefined();
  });

  it('the proposer may withdraw and never approve; another person may do either (B1)', () => {
    const proposed = { status: 'PROPOSED' as const, proposed_by: 'alice' };
    expect(decisionsFor(proposed, 'alice')).toEqual({ approve: false, decline: true });
    expect(decisionsFor(proposed, 'bob')).toEqual({ approve: true, decline: true });
    expect(decisionsFor(proposed, undefined)).toEqual({ approve: false, decline: false });
    expect(decisionsFor({ ...proposed, status: 'ACTIVE' }, 'bob')).toEqual({
      approve: false,
      decline: false,
    });
  });

  it('a proposal made against a set that is no longer active cannot be approved (D-9, B4)', () => {
    expect(stillCurrent({ base_rollout_id: 'act' }, active)).toBe(true);
    expect(stillCurrent({ base_rollout_id: 'older' }, active)).toBe(false);
    expect(stillCurrent({ base_rollout_id: null }, null)).toBe(true);
    expect(stillCurrent({ base_rollout_id: null }, active)).toBe(false);
  });

  it('checks a registration before it is sent (D-10)', () => {
    const good = { key: 'diagnosis.analysis', number: '3', checksum: SUM };
    expect(contentProblem(good)).toBeUndefined();
    expect(contentProblem({ ...good, key: 'Upper' })).toMatch(/key/);
    expect(contentProblem({ ...good, number: '0' })).toMatch(/whole number/);
    expect(contentProblem({ ...good, number: '1.5' })).toMatch(/whole number/);
    expect(contentProblem({ ...good, checksum: SUM.toUpperCase() })).toMatch(/SHA-256/);
    expect(contentProblem({ ...good, checksum: 'abc' })).toMatch(/SHA-256/);
    expect(modelProblem({ modelKey: 'model-1.5', label: '2026-11' })).toBeUndefined();
    expect(modelProblem({ modelKey: 'Model', label: '2026-11' })).toMatch(/model key/);
    expect(modelProblem({ modelKey: 'model', label: 'has space' })).toMatch(/label/);
  });

  it('the provider of a model registration is the active model’s, or the form is not offered (AC-3)', () => {
    expect(providerOf(active, versions)).toBe('prov');
    expect(providerOf(null, versions)).toBeUndefined();
    expect(providerOf({ ...active, model_version_id: 'gone' }, versions)).toBeUndefined();
  });
});
