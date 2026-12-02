import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  aiProviderSelectionFrom,
  controlledRunVersionsFrom,
  diagnosisAiSection,
} from './config.js';

const RUNTIME = {
  APP_ENV: 'development',
  NODE_ENV: 'production',
  SERVICE_NAME: 'fixora-ai-worker',
  SERVICE_VERSION: 'test',
};
const KEY = 'test-key-not-real-0000';
const IDS = {
  DIAGNOSIS_AI_MODEL_VERSION_ID: '11111111-1111-4111-8111-111111111111',
  DIAGNOSIS_AI_PROMPT_VERSION_ID: '22222222-2222-4222-8222-222222222222',
  DIAGNOSIS_AI_RULE_VERSION_ID: '33333333-3333-4333-8333-333333333333',
};

function select(extra: Record<string, string>, appEnv = 'development', termsSigned?: boolean) {
  const { config } = loadServerConfig({
    source: { ...RUNTIME, APP_ENV: appEnv, ...extra },
    sections: [diagnosisAiSection],
  });
  return aiProviderSelectionFrom(config.diagnosisAi, appEnv, termsSigned);
}

function refusal(extra: Record<string, string>, appEnv?: string, termsSigned?: boolean) {
  try {
    select(extra, appEnv, termsSigned);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).findings;
  }
  throw new Error('expected a configuration error');
}

describe('DIAGNOSIS_AI_PROVIDER selection (plan P2-1)', () => {
  test('with nothing set the provider is none: no analysis, whatever else is present', () => {
    expect(select({})).toEqual({ provider: 'none' });
    expect(select({ DIAGNOSIS_AI_PROVIDER: 'none' })).toEqual({ provider: 'none' });
    // a key set while the provider is none is inert
    expect(select({ DIAGNOSIS_ANTHROPIC_API_KEY: KEY, ...IDS })).toEqual({ provider: 'none' });
  });

  test('an unknown provider is a configuration error, never a silent none', () => {
    expect(() => select({ DIAGNOSIS_AI_PROVIDER: 'openai' })).toThrow(ConfigError);
    expect(() => select({ DIAGNOSIS_AI_PROVIDER: 'fake' })).toThrow(ConfigError);
  });

  test('the real provider, with the key; FIX-DIAG-011 D-17: the versions are the rollout record, not variables', () => {
    const chosen = select({ DIAGNOSIS_AI_PROVIDER: 'anthropic', DIAGNOSIS_ANTHROPIC_API_KEY: KEY });
    expect(chosen.provider).toBe('anthropic');
    if (chosen.provider !== 'anthropic') throw new Error('unreachable');
    expect(chosen.apiKey.reveal()).toBe(KEY);
    // the version-id variables are no longer part of the selection, set or not
    expect(Object.keys(chosen).sort()).toEqual(['apiKey', 'provider']);
    expect(
      Object.keys(
        select({ DIAGNOSIS_AI_PROVIDER: 'anthropic', DIAGNOSIS_ANTHROPIC_API_KEY: KEY, ...IDS }),
      ).sort(),
    ).toEqual(['apiKey', 'provider']);
  });

  test('FIX-DIAG-011 D-17: the controlled run alone needs the three version ids, each missing one named by key', () => {
    const load = (extra: Record<string, string>) =>
      loadServerConfig({ source: { ...RUNTIME, ...extra }, sections: [diagnosisAiSection] }).config
        .diagnosisAi;
    expect(controlledRunVersionsFrom(load(IDS))).toEqual({
      modelVersionId: IDS.DIAGNOSIS_AI_MODEL_VERSION_ID,
      promptVersionId: IDS.DIAGNOSIS_AI_PROMPT_VERSION_ID,
      ruleVersionId: IDS.DIAGNOSIS_AI_RULE_VERSION_ID,
    });
    try {
      controlledRunVersionsFrom(load({}));
      throw new Error('expected a configuration error');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).findings.map((f) => `${f.code} ${f.key}`).sort()).toEqual([
        'CONFIG_MISSING DIAGNOSIS_AI_MODEL_VERSION_ID',
        'CONFIG_MISSING DIAGNOSIS_AI_PROMPT_VERSION_ID',
        'CONFIG_MISSING DIAGNOSIS_AI_RULE_VERSION_ID',
      ]);
    }
  });

  test('fail closed: a missing key is a finding, named by key, never by value', () => {
    const findings = refusal({ DIAGNOSIS_AI_PROVIDER: 'anthropic' });
    expect(findings.map((f) => `${f.code} ${f.key}`).sort()).toEqual([
      'CONFIG_MISSING DIAGNOSIS_ANTHROPIC_API_KEY',
    ]);
    // only the key unset
    const noKey = refusal({ DIAGNOSIS_AI_PROVIDER: 'anthropic', ...IDS });
    expect(noKey.map((f) => f.key)).toEqual(['DIAGNOSIS_ANTHROPIC_API_KEY']);
    // an empty key is unset
    expect(() =>
      select({ DIAGNOSIS_AI_PROVIDER: 'anthropic', DIAGNOSIS_ANTHROPIC_API_KEY: '', ...IDS }),
    ).toThrow(ConfigError);
  });

  test('a version id that is not a lower-case uuid is refused without echoing it', () => {
    const findings = refusal({
      DIAGNOSIS_AI_PROVIDER: 'anthropic',
      DIAGNOSIS_ANTHROPIC_API_KEY: KEY,
      ...IDS,
      DIAGNOSIS_AI_PROMPT_VERSION_ID: 'not-a-uuid-secret-looking',
    });
    expect(findings).toHaveLength(1);
    expect(JSON.stringify(findings)).not.toContain('secret-looking');
    expect(JSON.stringify(findings)).not.toContain(KEY);
  });

  test('OD-W2-09: production refuses the real provider until the signed terms are recorded', () => {
    const real = { DIAGNOSIS_AI_PROVIDER: 'anthropic', DIAGNOSIS_ANTHROPIC_API_KEY: KEY, ...IDS };
    const findings = refusal(real, 'production');
    expect(findings.map((f) => f.key)).toEqual(['DIAGNOSIS_AI_PROVIDER']);
    expect(findings[0]?.message).toMatch(/OD-W2-09/);
    // none stays fine in production, and the reviewed flip of the constant (the third argument) lifts it
    expect(select({}, 'production')).toEqual({ provider: 'none' });
    expect(select(real, 'production', true).provider).toBe('anthropic');
    // staging carries test media only
    expect(select(real, 'staging').provider).toBe('anthropic');
  });

  test('the key is a secret: it never shows in the loaded config text', () => {
    const { config } = loadServerConfig({
      source: { ...RUNTIME, DIAGNOSIS_ANTHROPIC_API_KEY: KEY },
      sections: [diagnosisAiSection],
    });
    expect(JSON.stringify(config)).not.toContain(KEY);
    expect(String(config.diagnosisAi.DIAGNOSIS_ANTHROPIC_API_KEY)).not.toContain(KEY);
  });
});
