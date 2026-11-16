import { ConfigError } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  INTERIM_CANDIDATE_CODES,
  REAL_RUN_IMAGE_URL_VARIABLE,
  REAL_RUN_OPT_IN_VALUE,
  REAL_RUN_OPT_IN_VARIABLE,
  RealRunRefusal,
  runControlledAnalysis,
} from './controlled-run.js';
import { SYNTHETIC_CASE } from './synthetic-case.js';

/**
 * FIX-VS-002 Part 2, step 5: the controlled-run harness. Every test injects the HTTP boundary; the
 * global network guard (`test/no-network.setup.ts`) fails any test that reaches the network, and no
 * real key is used.
 */
const KEY = 'test-key-not-real-0000';
const ENV = {
  APP_ENV: 'staging',
  DIAGNOSIS_AI_PROVIDER: 'anthropic',
  DIAGNOSIS_ANTHROPIC_API_KEY: KEY,
  DIAGNOSIS_AI_MODEL_VERSION_ID: '11111111-1111-4111-8111-111111111111',
  DIAGNOSIS_AI_PROMPT_VERSION_ID: '22222222-2222-4222-8222-222222222222',
  DIAGNOSIS_AI_RULE_VERSION_ID: '33333333-3333-4333-8333-333333333333',
  [REAL_RUN_OPT_IN_VARIABLE]: REAL_RUN_OPT_IN_VALUE,
} as const;

const GOOD = {
  outcome: 'RESULT_READY',
  confidence: 0.7,
  hypotheses: [{ rank: 1, hypothesisCode: 'WORN_CARTRIDGE', confidence: 0.6 }],
  safetyFindings: [],
};

function boundary(overrides: { model?: string; usage?: unknown } = {}) {
  const sent: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] =
    [];
  const fetchImpl: typeof fetch = (input, init) => {
    sent.push({
      url: typeof input === 'string' ? input : 'non-string-input',
      body: JSON.parse(init?.body as string) as Record<string, unknown>,
      headers: init?.headers as Record<string, string>,
    });
    return Promise.resolve(
      new Response(
        JSON.stringify({
          model: overrides.model ?? 'claude-sonnet-5-5-served',
          content: [{ type: 'text', text: JSON.stringify(GOOD) }],
          stop_reason: 'end_turn',
          usage: overrides.usage ?? { input_tokens: 1000, output_tokens: 200 },
        }),
        { status: 200 },
      ),
    );
  };
  return { sent, fetchImpl };
}

async function refusalOf(env: Record<string, string | undefined>, fetchImpl: typeof fetch) {
  try {
    await runControlledAnalysis(env, fetchImpl);
  } catch (error) {
    return error;
  }
  throw new Error('expected a refusal');
}

describe('the controlled real-provider run', () => {
  test('refuses without the explicit opt-in, before any request', async () => {
    const b = boundary();
    for (const value of [undefined, '', 'yes', 'true', '1', REAL_RUN_OPT_IN_VALUE.toLowerCase()]) {
      const env: Record<string, string | undefined> = { ...ENV, [REAL_RUN_OPT_IN_VARIABLE]: value };
      const error = await refusalOf(env, b.fetchImpl);
      expect(error).toBeInstanceOf(RealRunRefusal);
      expect((error as RealRunRefusal).code).toBe('REAL_RUN_NOT_OPTED_IN');
    }
    expect(b.sent).toEqual([]);
  });

  test('refuses in production and with no environment named, before any request', async () => {
    const b = boundary();
    for (const appEnv of ['production', undefined, '']) {
      const error = await refusalOf({ ...ENV, APP_ENV: appEnv }, b.fetchImpl);
      expect((error as RealRunRefusal).code).toBe('REAL_RUN_PRODUCTION_REFUSED');
    }
    expect(b.sent).toEqual([]);
  });

  test('refuses a provider that is not anthropic and a missing key, naming keys never values', async () => {
    const b = boundary();
    const none = await refusalOf({ ...ENV, DIAGNOSIS_AI_PROVIDER: 'none' }, b.fetchImpl);
    expect(none).toBeInstanceOf(ConfigError);
    const noKey = await refusalOf({ ...ENV, DIAGNOSIS_ANTHROPIC_API_KEY: undefined }, b.fetchImpl);
    expect(noKey).toBeInstanceOf(ConfigError);
    expect(JSON.stringify((noKey as ConfigError).findings)).not.toContain(KEY);
    expect(b.sent).toEqual([]);
  });

  test('one request, to the sourced model with US-only inference, on the synthetic case only', async () => {
    const b = boundary();
    const record = await runControlledAnalysis(ENV, b.fetchImpl);
    expect(b.sent).toHaveLength(1);
    const [request] = b.sent;
    expect(request?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(request?.body.inference_geo).toBe('us');
    expect(request?.body.model).toBe('claude-sonnet-5-5');
    expect(JSON.stringify(request?.body)).toContain(SYNTHETIC_CASE.transcript);
    expect(record).toMatchObject({
      provider: 'anthropic',
      registeredModel: 'claude-sonnet-5-5',
      servedModel: 'claude-sonnet-5-5-served',
      inferenceGeo: 'us',
      calls: 1,
      withImage: false,
      usage: { inputUnits: 1000, outputUnits: 200 },
      outcome: 'RESULT_READY',
      hypothesisCodes: ['WORN_CARTRIDGE'],
      versions: {
        modelVersionId: ENV.DIAGNOSIS_AI_MODEL_VERSION_ID,
        promptVersionId: ENV.DIAGNOSIS_AI_PROMPT_VERSION_ID,
        ruleVersionId: ENV.DIAGNOSIS_AI_RULE_VERSION_ID,
      },
    });
    // cost: (1000 * 2 + 200 * 10) micro-USD at the 110 percent US-only multiplier, from the price list
    expect(record.costMicroUsd).toBe(Math.ceil((4000 * 110) / 100));
  });

  test('the answer cannot reach a household: no candidate code is approved by the deployed governance', async () => {
    const record = await runControlledAnalysis(ENV, boundary().fetchImpl);
    expect(record.publication.reachesAHousehold).toBe(false);
    expect(record.publication.approved).toEqual([]);
    for (const code of [...INTERIM_CANDIDATE_CODES, 'WORN_CARTRIDGE']) {
      expect(record.publication.candidates).toContain(code);
    }
  });

  test('a synthetic picture joins only as a derived image behind a link the runner supplies', async () => {
    const b = boundary();
    const link = 'https://signed.example.invalid/synthetic.jpg?sig=abc';
    const record = await runControlledAnalysis(
      { ...ENV, [REAL_RUN_IMAGE_URL_VARIABLE]: link },
      b.fetchImpl,
    );
    expect(record.withImage).toBe(true);
    expect(JSON.stringify(b.sent[0]?.body)).toContain(link);
    // the printed record names neither the key nor the link
    expect(JSON.stringify(record)).not.toContain(link);
    expect(JSON.stringify(record)).not.toContain(KEY);
  });

  test('never prints the key, a link or the case text', async () => {
    const record = await runControlledAnalysis(ENV, boundary().fetchImpl);
    const text = JSON.stringify(record);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(SYNTHETIC_CASE.transcript);
  });
});
