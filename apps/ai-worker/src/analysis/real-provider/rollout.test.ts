import type { ActiveAiRollout } from '@fixora/domain-diagnosis-ai/application';
import { describe, expect, test } from 'vitest';

import { REAL_PROVIDER_KEY } from './anthropic.js';
import { REAL_PROVIDER_MODEL, createRealProviderRolloutSource } from './index.js';
import { ANALYSIS_PROMPT } from './prompt.js';
import { createActiveRolloutSource, sha256Hex } from './rollout.js';

const IDS = {
  model: '00000000-0000-4000-8000-000000000001',
  prompt: '00000000-0000-4000-8000-000000000002',
  rule: '00000000-0000-4000-8000-000000000003',
} as const;
const PROMPT = 'the prompt this adapter sends';

function active(fields: {
  readonly providerKey?: string;
  readonly modelKey?: string;
  readonly checksum?: string;
}): ActiveAiRollout {
  return {
    ai_rollout_id: '00000000-0000-4000-8000-000000000009',
    environment: 'development',
    model: {
      model_version_id: IDS.model,
      provider_key: fields.providerKey ?? 'vendor',
      model_key: fields.modelKey ?? 'model-a',
      version_label: '1',
      created_at: '2026-12-01T00:00:00.000Z',
    },
    prompt: {
      prompt_version_id: IDS.prompt,
      prompt_key: 'diagnosis.analysis',
      version_number: 1,
      content_checksum: fields.checksum ?? sha256Hex(PROMPT),
      created_at: '2026-12-01T00:00:00.000Z',
    },
    rule: {
      rule_version_id: IDS.rule,
      rule_key: 'diagnosis.safety',
      version_number: 1,
      content_checksum: 'a'.repeat(64),
      created_at: '2026-12-01T00:00:00.000Z',
    },
  };
}

const source = (read: () => Promise<ActiveAiRollout | null>) =>
  createActiveRolloutSource({
    read,
    expected: { providerKey: 'vendor', modelKey: 'model-a', prompt: PROMPT },
  });

/** FIX-DIAG-011 plan D-17: the versions the real adapter runs as come from the active rollout. */
describe('the active rollout source of the real adapter', () => {
  test('answers the three ids of a rollout that names this adapter, its model and its prompt', async () => {
    await expect(source(() => Promise.resolve(active({}))).read()).resolves.toEqual({
      modelVersionId: IDS.model,
      promptVersionId: IDS.prompt,
      ruleVersionId: IDS.rule,
    });
  });

  test('answers nothing (a person reviews) with no rollout, another provider, model or prompt', async () => {
    for (const read of [
      () => Promise.resolve(null),
      () => Promise.resolve(active({ providerKey: 'another' })),
      () => Promise.resolve(active({ modelKey: 'model-b' })),
      () => Promise.resolve(active({ checksum: sha256Hex(`${PROMPT} `) })),
    ]) {
      await expect(source(read).read()).resolves.toBeUndefined();
    }
  });

  test('a failed read rejects, so the orchestrator fails closed', async () => {
    await expect(
      source(() => Promise.reject(new Error('database unavailable'))).read(),
    ).rejects.toThrow('database unavailable');
  });

  test('reads each time, never cached', async () => {
    let reads = 0;
    const counted = source(() => {
      reads += 1;
      return Promise.resolve(reads === 1 ? active({}) : null);
    });
    await expect(counted.read()).resolves.toBeDefined();
    await expect(counted.read()).resolves.toBeUndefined();
    expect(reads).toBe(2);
  });

  test('the real adapter expects its own provider, model and the SHA-256 of the prompt it sends', async () => {
    const real = createRealProviderRolloutSource(() =>
      Promise.resolve(
        active({
          providerKey: REAL_PROVIDER_KEY,
          modelKey: REAL_PROVIDER_MODEL,
          checksum: sha256Hex(ANALYSIS_PROMPT),
        }),
      ),
    );
    await expect(real.read()).resolves.toMatchObject({ modelVersionId: IDS.model });
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});
