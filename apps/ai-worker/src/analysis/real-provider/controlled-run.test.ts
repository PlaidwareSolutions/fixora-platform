import { ConfigError } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  INTERIM_CANDIDATE_CODES,
  oneCallBoundary,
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

/** The rejection of a promise, or a failure when it resolves. */
async function caught(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

async function refusalOf(env: Record<string, string | undefined>, fetchImpl: typeof fetch) {
  try {
    await runControlledAnalysis(env, { fetchImpl });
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
    const record = await runControlledAnalysis(ENV, { fetchImpl: b.fetchImpl });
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

  test('the record says the deployed governance lists no code: no candidate is approved', async () => {
    const record = await runControlledAnalysis(ENV, { fetchImpl: boundary().fetchImpl });
    expect(record.publication.governanceListsNoCode).toBe(true);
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
      { fetchImpl: b.fetchImpl },
    );
    expect(record.withImage).toBe(true);
    expect(JSON.stringify(b.sent[0]?.body)).toContain(link);
    // the printed record names the host only, never the key or the link
    expect(record.imageHost).toBe('signed.example.invalid');
    expect(JSON.stringify(record)).not.toContain(link);
    expect(JSON.stringify(record)).not.toContain('sig=abc');
    expect(JSON.stringify(record)).not.toContain(KEY);
  });

  test('never prints the key, a link or the case text', async () => {
    const record = await runControlledAnalysis(ENV, { fetchImpl: boundary().fetchImpl });
    const text = JSON.stringify(record);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(SYNTHETIC_CASE.transcript);
  });

  test('a picture link that is not https is refused before any request, and the link is not echoed', async () => {
    const b = boundary();
    for (const link of ['http://signed.example.invalid/x.jpg', 'file:///etc/passwd', 'not a url']) {
      const error = await refusalOf({ ...ENV, [REAL_RUN_IMAGE_URL_VARIABLE]: link }, b.fetchImpl);
      expect((error as RealRunRefusal).code).toBe('REAL_RUN_IMAGE_URL_INVALID');
      expect((error as Error).message).not.toContain(link);
    }
    expect(b.sent).toEqual([]);
  });

  test('a second request is refused by the one-call boundary', async () => {
    const b = boundary();
    const once = oneCallBoundary(b.fetchImpl);
    const body = JSON.stringify({ model: 'claude-sonnet-5-5', inference_geo: 'us' });
    await once.boundary('https://x.invalid/', { method: 'POST', body });
    const error = await caught(once.boundary('https://x.invalid/', { method: 'POST', body }));
    expect((error as RealRunRefusal).code).toBe('REAL_RUN_SECOND_CALL');
    expect(b.sent).toHaveLength(1);
    expect(once.calls()).toBe(2);
  });

  test('a request that is not US-only, or names another model, is refused before it leaves', async () => {
    for (const sent of [
      { model: 'claude-sonnet-5-5', inference_geo: 'eu' },
      { model: 'claude-sonnet-5-5' },
      { model: 'another-model', inference_geo: 'us' },
    ]) {
      const b = boundary();
      const once = oneCallBoundary(b.fetchImpl);
      const error = await caught(
        once.boundary('https://x.invalid/', { method: 'POST', body: JSON.stringify(sent) }),
      );
      expect((error as RealRunRefusal).code).toBe('REAL_RUN_GEO_NOT_US');
      expect(b.sent).toEqual([]);
    }
  });

  test('an HTTP 500 is a stable code that echoes neither the key nor the body', async () => {
    let calls = 0;
    const failing: typeof fetch = () => {
      calls += 1;
      return Promise.resolve(new Response(`boom ${KEY}`, { status: 500 }));
    };
    const error = await refusalOf(ENV, failing);
    expect((error as { code?: string }).code).toBe('AI_PROVIDER_FAILED');
    expect(JSON.stringify(error)).not.toContain(KEY);
    expect((error as Error).message).not.toContain(KEY);
    expect(calls).toBe(1); // no retry: the harness never makes a second request
  });

  test('a timeout aborts the one request, is rethrown as the abort and is not retried', async () => {
    let calls = 0;
    const hanging: typeof fetch = (_input, init) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason as Error);
        });
      });
    };
    const error = await (async () => {
      try {
        await runControlledAnalysis(ENV, { fetchImpl: hanging, timeoutMs: 20 });
      } catch (e) {
        return e;
      }
      throw new Error('expected an abort');
    })();
    expect((error as Error).name).toBe('TimeoutError');
    expect(calls).toBe(1);
  });
});
