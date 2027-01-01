import { createStaticMediaConsent } from '@fixora/domain-diagnosis-ai/application';
import type {
  DiagnosisApplication,
  OrchestrationPlan,
} from '@fixora/domain-diagnosis-ai/application';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink, createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createLock } from '@fixora/platform-queues';
import { createMemoryRedisStore } from '@fixora/platform-queues/testing';
import { SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  AI_PROVIDER_BUSY,
  AI_PROVIDER_FAILED,
  AI_PROVIDER_NO_INPUT,
  AI_PROVIDER_REJECTED as rejectedDefinition,
} from './errors.js';
import { type Behaviour, createFakeProvider } from '../test-support/analysis-fakes.js';
import { createOrchestrator } from './orchestrator.js';
import type { AnalysisVersionSource } from './ports.js';

/**
 * The Part 2 additions of the orchestrator on a stubbed application (no database): consent re-read
 * before every send (AC-P2-05), the per-case lease (AC-P2-04), money (AC-P2-03) and a request the
 * provider will never accept (not retried). The same rules run against PostgreSQL and the real
 * adapter over a mocked HTTP boundary in `real-provider.integration.test.ts`.
 */
const USER = '99999999-9999-4999-8999-999999999999';
const CASE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const EVENT = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const ASSET = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SETTINGS = { callTimeoutMs: 200, providerAttempts: 3, backoffMs: 1, readLinkSeconds: 60 };
const identity = {
  service_name: 'fixora-ai-worker',
  service_version: 'test',
  environment: 'development',
} as const;

const plan = (over: Partial<OrchestrationPlan> = {}): OrchestrationPlan => ({
  diagnostic_case_id: CASE,
  owner_user_id: USER,
  status: 'ANALYZING',
  version: 5,
  property_context_version: 3,
  safety_hold: 'NONE',
  media_failed: false,
  pending_media_count: 0,
  evidence: {
    media: [{ asset_id: ASSET, content_type: 'image/jpeg', object_key: 'k', derived: true }],
    transcripts: [],
    intake_answers: [],
  },
  ...over,
});

function rig(
  options: {
    plan?: OrchestrationPlan;
    /** One reading of the case after another; the last one repeats. */
    readings?: OrchestrationPlan[];
    consent?: boolean;
    lease?: boolean;
    answer?: unknown;
    behaviours?: Behaviour[];
    versions?: AnalysisVersionSource;
    costRecordFails?: boolean | 'stalls';
  } = {},
) {
  const exporter = createMemoryExporter();
  const telemetry = createTelemetry({ identity, exporter });
  const sink = createMemorySink();
  const logger = createLogger({ identity, sink });
  const recorded: { analysis: { kind: string; reason?: string } }[] = [];
  const providerCalls: Record<string, unknown>[] = [];
  const readings = [...(options.readings ?? [options.plan ?? plan()])];
  const read = (): OrchestrationPlan =>
    (readings.length > 1 ? readings.shift() : readings[0]) ?? plan();
  const diagnosis = {
    queries: { getOrchestrationPlan: () => Promise.resolve(read()) },
    commands: {
      recordAIAnalysis: (_tx: unknown, input: { analysis: { kind: string; reason?: string } }) => {
        recorded.push(input);
        return Promise.resolve({ data: { accepted: input.analysis.kind === 'output' } });
      },
      recordAiProviderCall: (_tx: unknown, input: Record<string, unknown>) => {
        if (options.costRecordFails === true)
          return Promise.reject(new RangeError('database down'));
        if (options.costRecordFails === 'stalls') return new Promise(() => undefined);
        providerCalls.push(input);
        return Promise.resolve({ recorded: true });
      },
    },
  } as unknown as DiagnosisApplication;
  const provider = createFakeProvider({
    kind: 'answer',
    answer: options.answer ?? {
      schemaVersion: 1,
      output: { outcome: 'RESULT_READY' },
      usage: { inputUnits: 1000, outputUnits: 200 },
      costMicroUsd: 4400,
    },
  });
  if (options.behaviours) provider.next(...options.behaviours);
  const consent = createStaticMediaConsent();
  consent.grant(USER, { mediaCapture: true, audioNarration: true });
  const store = createMemoryRedisStore();
  const lease = createLock(store, {
    environment: 'development',
    entity: 'ai-analysis',
    leaseMs: 60_000,
  });
  const orchestrator = createOrchestrator({
    database: { transaction: (work) => work({} as Transaction) },
    diagnosis,
    store: {
      signRead: () => ({ url: new SecretValue('https://objects.example.invalid/x') }),
    } as never,
    provider,
    settings: SETTINGS,
    ...(options.consent === false ? {} : { consent }),
    ...(options.lease === true ? { lease } : {}),
    ...(options.versions === undefined ? {} : { versions: options.versions }),
    ...(options.costRecordFails === 'stalls' ? { costRecordTimeoutMs: 20 } : {}),
    logger,
    telemetry,
    sleep: () => Promise.resolve(),
  });
  const metric = (name: string) =>
    exporter.records.filter((r) => r.kind === 'metric' && r.name === name);
  const warnings = () =>
    sink.records.filter(
      (r) => r.level === 'warn' && r.message === 'ai provider call may not be recorded',
    );
  return {
    orchestrator,
    provider,
    consent,
    recorded,
    providerCalls,
    warnings,
    logged: () => sink.records,
    metric,
    store,
    lease,
    diagnosis,
  };
}

const run = (r: ReturnType<typeof rig>) => r.orchestrator.run({ eventId: EVENT, caseId: CASE });

describe('AC-P2-05: consent is re-read before every send', () => {
  test('granted: the provider is called once and the answer is recorded (positive control)', async () => {
    const r = rig();
    expect(await run(r)).toBe('analysed');
    expect(r.provider.calls()).toBe(1);
    expect(r.consent.reads).toBe(1);
    expect(r.recorded.map((x) => x.analysis.kind)).toEqual(['output']);
  });

  test('media capture withdrawn: nothing is sent, the case goes to a person, the block is counted', async () => {
    const r = rig();
    r.consent.withdraw(USER);
    expect(await run(r)).toBe('analysed');
    expect(r.provider.calls()).toBe(0);
    expect(r.recorded).toHaveLength(1);
    expect(r.recorded[0]?.analysis).toEqual({ kind: 'failure', reason: 'PROVIDER_ERROR' });
    const blocked = r.metric('diagnosis.ai_sends_blocked');
    expect(blocked.map((m) => (m.kind === 'metric' ? m.labels.reason : ''))).toEqual(['consent']);
    // no cost: nothing was billed
    expect(r.metric('diagnosis.ai_cost_micro_usd')).toHaveLength(0);
  });

  test('narration is needed only when a transcript would be sent', async () => {
    const noNarration = (r: ReturnType<typeof rig>): void => {
      r.consent.grant(USER, { mediaCapture: true, audioNarration: false });
    };
    const without = rig();
    noNarration(without);
    await run(without);
    expect(without.provider.calls()).toBe(1);
    const withTranscript = rig({
      plan: plan({
        evidence: {
          media: plan().evidence.media,
          transcripts: [{ asset_id: ASSET, text: 'it drips' }],
          intake_answers: [],
        },
      }),
    });
    noNarration(withTranscript);
    await run(withTranscript);
    expect(withTranscript.provider.calls()).toBe(0);
    expect(withTranscript.recorded[0]?.analysis).toEqual({
      kind: 'failure',
      reason: 'PROVIDER_ERROR',
    });
  });

  test('a withdrawal between two attempts stops the second send', async () => {
    const r = rig({ behaviours: [{ kind: 'throw' }] });
    // the first attempt fails; the household withdraws before the second
    const original = r.consent.readMediaConsent.bind(r.consent);
    let reads = 0;
    r.consent.readMediaConsent = (userId: string) => {
      reads += 1;
      if (reads === 2) r.consent.withdraw(USER);
      return original(userId);
    };
    await run(r);
    expect(r.provider.calls()).toBe(1);
    expect(reads).toBe(2);
    expect(r.recorded[0]?.analysis).toEqual({ kind: 'failure', reason: 'PROVIDER_ERROR' });
  });

  test('a consent that cannot be read sends nothing and fails retryably; no state changes', async () => {
    const r = rig();
    r.consent.fail(new Error('identity down'));
    const error = await run(r).catch((e: unknown) => e);
    expect((error as AppError).code).toBe('AI_CONSENT_UNAVAILABLE');
    expect((error as AppError).retryable).toBe(true);
    expect(r.provider.calls()).toBe(0);
    expect(r.recorded).toHaveLength(0);
  });

  test('anything but GRANTED is no consent (a view the port could return)', async () => {
    const r = rig();
    r.consent.readMediaConsent = () =>
      Promise.resolve({ mediaCapture: 'WITHDRAWN', audioNarration: 'GRANTED' } as never);
    await run(r);
    expect(r.provider.calls()).toBe(0);
  });

  test('the user read is the case owner, not an actor the caller names', async () => {
    const r = rig();
    const seen: string[] = [];
    const original = r.consent.readMediaConsent.bind(r.consent);
    r.consent.readMediaConsent = (userId: string) => {
      seen.push(userId);
      return original(userId);
    };
    await run(r);
    expect(seen).toEqual([USER]);
  });
});

describe('AC-P2-04: at most one provider call per case is in flight', () => {
  test('the lease is held through the record: a second delivery between answer and commit is refused (review m-3)', async () => {
    const r = rig({ lease: true });
    let commit!: () => void;
    const gate = new Promise<void>((resolve) => {
      commit = resolve;
    });
    let atRecord!: () => void;
    const reached = new Promise<void>((resolve) => {
      atRecord = resolve;
    });
    const stub = r.diagnosis as unknown as {
      commands: { recordAIAnalysis: (...a: unknown[]) => Promise<unknown> };
    };
    const original = stub.commands.recordAIAnalysis;
    stub.commands.recordAIAnalysis = async (...args) => {
      atRecord();
      await gate;
      return original(...args);
    };
    const first = run(r);
    await reached; // the provider has answered; the commit has not happened
    expect(r.provider.calls()).toBe(1);
    const second = await run(r).catch((e: unknown) => e);
    expect((second as AppError).code).toBe('AI_PROVIDER_BUSY');
    expect(r.provider.calls()).toBe(1);
    commit();
    expect(await first).toBe('analysed');
    expect(r.store.keys()).toEqual([]);
  });

  test('two simultaneous runs of one case: one call, the other refused as busy and retryable', async () => {
    const r = rig({ lease: true });
    // the first call hangs until released, so the second run meets the lease
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = r.provider.analyze.bind(r.provider);
    r.provider.analyze = async (request, call) => {
      await gate;
      return original(request, call);
    };
    const first = run(r);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await run(r).catch((e: unknown) => e);
    expect((second as AppError).code).toBe('AI_PROVIDER_BUSY');
    expect((second as AppError).retryable).toBe(true);
    release();
    expect(await first).toBe('analysed');
    expect(r.provider.calls()).toBe(1);
    expect(r.recorded).toHaveLength(1);
  });

  test('G-OPS-004-7: a delivery that read the case before another one finished it, and then got the lease, makes no second paid call', async () => {
    const later = {
      ...plan(),
      status: 'PRELIMINARY_RESULT_READY',
      version: 99,
    } as OrchestrationPlan;
    const r = rig({ lease: true, readings: [plan(), later] });
    await expect(run(r)).resolves.toBe('skipped');
    expect(r.provider.calls()).toBe(0);
    expect(r.recorded).toEqual([]);
    expect((await r.lease.acquire(CASE)).acquired).toBe(true); // given back
  });

  test('the lease is released after the call, after a failure, and after a blocked send', async () => {
    const r = rig({
      lease: true,
      behaviours: [{ kind: 'throw' }, { kind: 'throw' }, { kind: 'throw' }],
    });
    await run(r); // three failures
    expect(r.store.keys()).toEqual([]);
    const ok = rig({ lease: true });
    await run(ok);
    expect(ok.store.keys()).toEqual([]);
    const withdrawn = rig({ lease: true });
    withdrawn.consent.withdraw(USER);
    await run(withdrawn);
    expect(withdrawn.store.keys()).toEqual([]);
  });

  test('a lease held by someone else refuses before any consent read or call', async () => {
    const r = rig({ lease: true });
    const held = await r.lease.acquire(CASE);
    expect(held.acquired).toBe(true);
    await expect(run(r)).rejects.toMatchObject({ code: 'AI_PROVIDER_BUSY' });
    expect(r.provider.calls()).toBe(0);
    expect(r.consent.reads).toBe(0);
  });
});

describe('AC-P2-03: money', () => {
  test('the cost an adapter reports is counted in micro-dollars beside the units', async () => {
    const r = rig();
    await run(r);
    const cost = r.metric('diagnosis.ai_cost_micro_usd');
    expect(cost.map((m) => (m.kind === 'metric' ? m.value : -1))).toEqual([4400]);
    expect(r.metric('diagnosis.ai_unpriced_calls')).toHaveLength(0);
  });

  test('usage without a cost (an unpriced adapter) is counted as unpriced, never as free', async () => {
    const r = rig({
      answer: {
        schemaVersion: 1,
        output: { outcome: 'RESULT_READY' },
        usage: { inputUnits: 5, outputUnits: 2 },
      },
    });
    await run(r);
    expect(r.metric('diagnosis.ai_cost_micro_usd')).toHaveLength(0);
    expect(r.metric('diagnosis.ai_unpriced_calls')).toHaveLength(1);
  });

  test('a malformed answer is still billed: its cost is counted and the case goes to review', async () => {
    const r = rig({
      answer: {
        schemaVersion: 1,
        output: null,
        usage: { inputUnits: 1000, outputUnits: 200 },
        costMicroUsd: 4400,
      },
    });
    await run(r);
    expect(r.metric('diagnosis.ai_cost_micro_usd')).toHaveLength(1);
    expect(r.recorded[0]?.analysis).toEqual({ kind: 'failure', reason: 'MALFORMED_OUTPUT' });
  });

  test('a malformed cost report is not counted (negative, fractional)', async () => {
    for (const costMicroUsd of [-1, 1.5, '10', Number.NaN]) {
      const r = rig({
        answer: {
          schemaVersion: 1,
          output: { outcome: 'X' },
          usage: { inputUnits: 1, outputUnits: 1 },
          costMicroUsd,
        },
      });
      await run(r);
      expect(r.metric('diagnosis.ai_cost_micro_usd')).toHaveLength(0);
      expect(r.metric('diagnosis.ai_unpriced_calls')).toHaveLength(1);
    }
  });

  test('no case id, user id or link in any metric', async () => {
    const r = rig();
    r.consent.withdraw(USER);
    await run(r);
    const everything = JSON.stringify([
      ...r.metric('diagnosis.ai_sends_blocked'),
      ...r.metric('diagnosis.ai_cost_micro_usd'),
    ]);
    expect(everything).not.toContain(CASE);
    expect(everything).not.toContain(USER);
  });
});

describe('FIX-DIAG-012: a billed answer is stored as a cost record', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  test('one record per billed answer: the units, the cost, a fresh call id, no case and no person', async () => {
    const r = rig();
    await run(r);
    await run(r);
    expect(r.providerCalls).toHaveLength(2);
    const [first, second] = r.providerCalls;
    expect(Object.keys(first ?? {}).sort()).toEqual([
      'actor',
      'callId',
      'costMicroUsd',
      'inputUnits',
      'outputUnits',
    ]);
    expect(first).toMatchObject({
      actor: { type: 'system' },
      inputUnits: 1000,
      outputUnits: 200,
      costMicroUsd: 4400,
    });
    expect(String(first?.callId)).toMatch(UUID);
    expect(second?.callId).not.toBe(first?.callId);
    const stored = JSON.stringify(r.providerCalls);
    expect(stored).not.toContain(CASE);
    expect(stored).not.toContain(USER);
    expect(r.metric('diagnosis.ai_cost_record_failures')).toHaveLength(0);
  });

  test('an unpriced answer is recorded with no cost; a malformed cost is no cost', async () => {
    for (const costMicroUsd of [undefined, -1, 1.5, '10']) {
      const r = rig({
        answer: {
          schemaVersion: 1,
          output: { outcome: 'RESULT_READY' },
          usage: { inputUnits: 5, outputUnits: 2 },
          ...(costMicroUsd === undefined ? {} : { costMicroUsd }),
        },
      });
      await run(r);
      expect(r.providerCalls).toMatchObject([
        { inputUnits: 5, outputUnits: 2, costMicroUsd: null },
      ]);
    }
  });

  test('a malformed answer is still billed and still recorded', async () => {
    const r = rig({
      answer: {
        schemaVersion: 1,
        output: null,
        usage: { inputUnits: 1000, outputUnits: 200 },
        costMicroUsd: 4400,
      },
    });
    await run(r);
    expect(r.providerCalls).toMatchObject([{ costMicroUsd: 4400 }]);
    expect(r.recorded[0]?.analysis).toEqual({ kind: 'failure', reason: 'MALFORMED_OUTPUT' });
  });

  test('nothing sent or no usage reported: nothing is recorded', async () => {
    const blocked = rig();
    blocked.consent.withdraw(USER);
    await run(blocked);
    expect(blocked.providerCalls).toHaveLength(0);
    const noUsage = rig({ answer: { schemaVersion: 1, output: { outcome: 'RESULT_READY' } } });
    await run(noUsage);
    expect(noUsage.providerCalls).toHaveLength(0);
  });

  test('a record that cannot be written never fails the analysis: it is counted and logged with its figures', async () => {
    const r = rig({ costRecordFails: true });
    expect(await run(r)).toBe('analysed');
    expect(r.recorded.map((x) => x.analysis.kind)).toEqual(['output']);
    expect(r.metric('diagnosis.ai_cost_record_failures')).toHaveLength(1);
    // the counter of the spend is kept whatever became of the record
    expect(r.metric('diagnosis.ai_cost_micro_usd')).toHaveLength(1);
    const warnings = r.warnings();
    expect(warnings).toHaveLength(1);
    const logged = JSON.stringify(warnings);
    expect(logged).toContain('4400');
    // the kind of failure, never its message; the id of the write, never the case
    expect(logged).toContain('RangeError');
    expect(logged).not.toContain('database down');
    expect(logged).toMatch(/"call_id":"[0-9a-f-]{36}"/);
    expect(logged).not.toContain(CASE);
  });

  test('a write that stalls is given up on: the analysis is recorded and the stall is counted', async () => {
    const r = rig({ costRecordFails: 'stalls' });
    expect(await run(r)).toBe('analysed');
    expect(r.recorded.map((x) => x.analysis.kind)).toEqual(['output']);
    expect(r.metric('diagnosis.ai_cost_record_failures')).toHaveLength(1);
    expect(JSON.stringify(r.warnings())).toContain('CostRecordStalled');
  });

  test('the versions the send ran as are on the record', async () => {
    const versions = {
      modelVersionId: '11111111-1111-4111-8111-111111111111',
      promptVersionId: '22222222-2222-4222-8222-222222222222',
      ruleVersionId: '33333333-3333-4333-8333-333333333333',
    };
    const r = rig({ versions: { read: () => Promise.resolve(versions) } });
    expect(await run(r)).toBe('analysed');
    expect(r.provider.requests()[0]?.versions).toEqual(versions);
    expect(r.providerCalls).toMatchObject([{ versions }]);
  });
});

describe('a request the provider will never accept is not sent again', () => {
  test('a non-retryable provider error stops the attempts; a retryable one uses them all', async () => {
    const rejected = rig();
    let rejectedCalls = 0;
    rejected.provider.analyze = () => {
      rejectedCalls += 1;
      return Promise.reject(new AppError(rejectedDefinition));
    };
    await run(rejected);
    expect(rejectedCalls).toBe(1);
    expect(rejected.recorded[0]?.analysis).toEqual({ kind: 'failure', reason: 'PROVIDER_ERROR' });
    const flaky = rig({ behaviours: [{ kind: 'throw' }, { kind: 'throw' }, { kind: 'throw' }] });
    await run(flaky);
    expect(flaky.provider.calls()).toBe(3);
  });
});

describe('a read link outlives the whole analysis', () => {
  test('a link shorter than every call and back-off is refused at construction', () => {
    const make = (readLinkSeconds: number) => () =>
      createOrchestrator({
        database: { transaction: (work) => work({} as Transaction) },
        diagnosis: {} as DiagnosisApplication,
        store: {} as never,
        provider: createFakeProvider({ kind: 'throw' }),
        settings: { callTimeoutMs: 1_000, providerAttempts: 3, backoffMs: 100, readLinkSeconds },
        logger: createLogger({ identity, sink: createMemorySink() }),
        telemetry: createTelemetry({ identity, exporter: createMemoryExporter() }),
      });
    // 3 calls of 1000 ms and waits of 100 and 200 ms is 3300 ms: 3 seconds is short, 4 is enough
    expect(make(3)).toThrow(/readLinkSeconds must cover/);
    expect(make(4)).not.toThrow();
  });
});

describe('FIX-DIAG-011 D-17: every send runs as the active AI rollout, read just before it', () => {
  const VERSIONS = {
    modelVersionId: '11111111-1111-4111-8111-111111111111',
    promptVersionId: '22222222-2222-4222-8222-222222222222',
    ruleVersionId: '33333333-3333-4333-8333-333333333333',
  };

  test('an active rollout: its versions travel with the request (positive control)', async () => {
    let reads = 0;
    const r = rig({
      versions: {
        read: () => {
          reads += 1;
          return Promise.resolve(VERSIONS);
        },
      },
    });
    expect(await run(r)).toBe('analysed');
    expect(reads).toBe(1);
    expect(r.provider.calls()).toBe(1);
    expect(r.provider.requests()[0]?.versions).toEqual(VERSIONS);
    expect(r.recorded.map((x) => x.analysis.kind)).toEqual(['output']);
  });

  test.each([
    ['no rollout is active', () => Promise.resolve(undefined)],
    ['the rollout cannot be read', () => Promise.reject(new Error('database unavailable'))],
  ])('%s: nothing is sent, a person reviews the case, the block is counted', async (_, read) => {
    const r = rig({ versions: { read } });
    expect(await run(r)).toBe('analysed');
    expect(r.provider.calls()).toBe(0);
    expect(r.consent.reads).toBe(0);
    expect(r.recorded.map((x) => x.analysis)).toEqual([
      { kind: 'failure', reason: 'PROVIDER_ERROR' },
    ]);
    const blocked = r.metric('diagnosis.ai_sends_blocked');
    expect(blocked.map((m) => (m.kind === 'metric' ? m.labels.reason : ''))).toEqual(['rollout']);
    expect(r.metric('diagnosis.ai_cost_micro_usd')).toHaveLength(0);
  });

  test('Constitution section 11: a held case is routed to a person and the rollout is never read', async () => {
    let reads = 0;
    const r = rig({
      plan: plan({ status: 'MEDIA_PROCESSING', safety_hold: 'REFUSED' }),
      versions: {
        read: () => {
          reads += 1;
          return Promise.resolve(VERSIONS);
        },
      },
    });
    const routed: unknown[] = [];
    (r.diagnosis.commands as { routeHeldCaseToReview: unknown }).routeHeldCaseToReview = (
      _tx: unknown,
      input: unknown,
    ) => {
      routed.push(input);
      return Promise.resolve({ data: {} });
    };
    expect(await run(r)).toBe('routed');
    expect(routed).toHaveLength(1);
    expect(reads).toBe(0);
    expect(r.provider.calls()).toBe(0);
  });
});

describe('G-PROD-004-4: the log names the code of a failed provider call, and nothing else of it', () => {
  const SECRET = 'leak-canary the kitchen of a customer';
  const callLines = (r: ReturnType<typeof rig>) =>
    r
      .logged()
      .filter((l) => l.message === 'orchestrator step' && l.step === 'RunMultimodalAnalysis')
      .map((l) => ({ outcome: l.outcome, failure: l.failure }));
  /** A run whose provider fails every call with `error`. */
  const failing = async (error: Error) => {
    const r = rig();
    r.provider.analyze = () => Promise.reject(error);
    await run(r);
    return r;
  };

  test.each([
    ['an outage', AI_PROVIDER_FAILED, 3],
    ['a rejected request', rejectedDefinition, 1],
    ['a case with nothing to send', AI_PROVIDER_NO_INPUT, 1],
  ] as const)('%s is named, once for each attempt', async (_name, definition, attempts) => {
    const r = await failing(new AppError(definition, { cause: new Error(SECRET) }));
    expect(callLines(r)).toEqual(
      Array.from({ length: attempts }, () => ({ outcome: 'error', failure: definition.code })),
    );
    expect(JSON.stringify(r.logged())).not.toContain('leak-canary');
  });

  test('a call that never answers is named as a timeout', async () => {
    const r = rig({ behaviours: [{ kind: 'hang' }, { kind: 'hang' }, { kind: 'hang' }] });
    await run(r);
    expect(callLines(r)).toEqual(
      Array.from({ length: 3 }, () => ({ outcome: 'timeout', failure: 'AI_PROVIDER_TIMEOUT' })),
    );
  });

  const UNLISTED: readonly (readonly [string, () => Error])[] = [
    ['a plain error', () => new Error(SECRET)],
    ['a class named after the content', () => Object.assign(new Error('x'), { name: SECRET })],
    ['a code of its own', () => Object.assign(new Error('x'), { code: SECRET })],
    ['a bare text', () => SECRET as unknown as Error],
    ['a code of ours that is not on the list', () => new AppError(AI_PROVIDER_BUSY)],
    [
      'an unlisted code with content in it',
      () => new AppError({ ...AI_PROVIDER_FAILED, code: SECRET }),
    ],
  ];

  test.each(UNLISTED)('%s is only UNKNOWN', async (_name, make) => {
    const r = await failing(make());
    const lines = callLines(r);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toEqual({ outcome: 'error', failure: 'UNKNOWN' });
    expect(JSON.stringify(r.logged())).not.toContain('leak-canary');
  });

  /** An `AppError` whose `code` is what `read` answers, as a subclass and as a proxy. */
  const answering = (read: () => string): readonly (readonly [string, Error])[] => {
    class Changing extends AppError {
      override get code(): string {
        return read();
      }
    }
    return [
      ['a subclass', new Changing(AI_PROVIDER_FAILED)],
      [
        'a proxy',
        new Proxy(new AppError(AI_PROVIDER_FAILED), {
          get: (target, key) =>
            key === 'code' ? read() : (Reflect.get(target, key, target) as unknown),
        }),
      ],
    ];
  };

  test('a code that changes after the first reading is never repeated', async () => {
    for (const index of [0, 1]) {
      let reads = 0;
      const read = (): string => (reads++ % 2 === 0 ? AI_PROVIDER_FAILED.code : SECRET);
      const [name, error] = answering(read)[index] ?? [];
      if (error === undefined) throw new Error('no such case');
      const r = await failing(error);
      expect(callLines(r).length, name).toBeGreaterThan(0);
      expect(JSON.stringify(r.logged()), name).not.toContain('leak-canary');
    }
  });

  test('a code that throws when it is read is UNKNOWN, and the case still ends as a failed call', async () => {
    for (const [name, error] of answering(() => {
      throw new Error(SECRET);
    })) {
      const r = await failing(error);
      const lines = callLines(r);
      expect(lines.length, name).toBeGreaterThan(0);
      for (const line of lines) expect(line).toEqual({ outcome: 'error', failure: 'UNKNOWN' });
      expect(JSON.stringify(r.logged()), name).not.toContain('leak-canary');
    }
  });

  test('a call that is answered names no failure, and the counter gets no new label', async () => {
    const good = rig();
    await run(good);
    expect(good.logged().some((l) => 'failure' in l)).toBe(false);
    const bad = await failing(new AppError(AI_PROVIDER_FAILED));
    const counted = bad.metric('diagnosis.orchestrator_steps');
    expect(counted.length).toBeGreaterThan(0);
    for (const m of counted) {
      if (m.kind !== 'metric') continue;
      expect(Object.keys(m.labels).sort()).toEqual(['outcome', 'step']);
      expect(['error', 'failure_recorded']).toContain(m.labels.outcome);
    }
  });
});
