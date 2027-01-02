import { DelayedError } from 'bullmq';
import { beforeEach, describe, expect, test, vi } from 'vitest';

type Processor = (job: unknown, token?: string) => Promise<void>;
type Failed = (job: unknown, error: Error) => void;
const captured: {
  processor?: Processor | undefined;
  failed?: Failed;
  maxStalledCount?: number | undefined;
} = {};

vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  class FakeWorker {
    constructor(_queue: string, processor: Processor, options: { maxStalledCount?: number }) {
      captured.processor = processor;
      captured.maxStalledCount = options.maxStalledCount;
    }
    on(name: string, listener: Failed): this {
      if (name === 'failed') captured.failed = listener;
      return this;
    }
    run(): Promise<void> {
      return Promise.resolve();
    }
    close(): Promise<void> {
      return Promise.resolve();
    }
  }
  return { ...actual, Worker: FakeWorker };
});

const { createEventJobWorker } = await import('./event-worker.js');

const SETTINGS = {
  concurrency: 1,
  maxAttempts: 2,
  backoffBaseMs: 10,
  backoffMaxMs: 500,
  jobTimeoutMs: 1_000,
  jobRetentionMs: 60_000,
};
const logger = { warn: vi.fn(), error: vi.fn() } as never;

function build(over: {
  process?: () => Promise<void>;
  onExhausted?: (job: unknown, error: unknown) => Promise<void>;
  maxAttempts?: number;
}) {
  createEventJobWorker({
    connection: { close: () => Promise.resolve(), client: {} } as never,
    environment: 'development',
    logger,
    settings: { ...SETTINGS, maxAttempts: over.maxAttempts ?? SETTINGS.maxAttempts },
    process: over.process ?? (() => Promise.reject(new Error('handler failed'))),
    onExhausted: over.onExhausted ?? (() => Promise.resolve()),
  });
  const processor = captured.processor;
  if (processor === undefined) throw new Error('no processor');
  return processor;
}

const fakeJob = (
  attemptsStarted: number,
  moveToDelayed = vi.fn(() => Promise.resolve()),
  stalledCounter = 0,
) => ({
  id: 'job-1',
  name: 'event.dispatch',
  data: {},
  attemptsStarted,
  moveToDelayed,
  stalledCounter,
});

describe('the event job processor (FIX-ID-004 review A and H)', () => {
  beforeEach(() => {
    captured.processor = undefined;
  });

  test('A: when the failure record cannot be written the last attempt is delayed, not completed', async () => {
    const processor = build({ onExhausted: () => Promise.reject(new Error('postgres down')) });
    const job = fakeJob(2);
    const before = Date.now();
    await expect(processor(job, 'tok')).rejects.toBeInstanceOf(DelayedError);
    expect(job.moveToDelayed).toHaveBeenCalledTimes(1);
    const [when, token] = job.moveToDelayed.mock.calls[0] as unknown as [number, string];
    expect(token).toBe('tok');
    expect(when).toBeGreaterThanOrEqual(before + SETTINGS.backoffMaxMs);
  });

  test('A: when the record is written the last attempt completes', async () => {
    const processor = build({});
    const job = fakeJob(2);
    await expect(processor(job, 'tok')).resolves.toBeUndefined();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  test('A: with no lock token a record failure fails the job instead of completing it', async () => {
    const processor = build({ onExhausted: () => Promise.reject(new Error('postgres down')) });
    await expect(processor(fakeJob(2))).rejects.toThrow('postgres down');
  });

  test('H: a failing moveToDelayed is retried and the job still recovers', async () => {
    const processor = build({});
    const move = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('script error'))
      .mockResolvedValue(undefined);
    const job = fakeJob(1, move);
    await expect(processor(job, 'tok')).rejects.toBeInstanceOf(DelayedError);
    expect(move).toHaveBeenCalledTimes(2);
  });

  test('H: if moveToDelayed never succeeds the error propagates so BullMQ fails the job for the failed listener to record', async () => {
    const processor = build({});
    const move = vi.fn(() => Promise.reject(new Error('script error')));
    await expect(processor(fakeJob(1, move), 'tok')).rejects.toThrow('script error');
    expect(move).toHaveBeenCalledTimes(3);
  });
});

describe('the stall limit of its own', () => {
  test.each([
    [1, 1],
    [2, 2],
    [3, 3],
    [8, 3],
    [10, 3],
  ])('with %i attempts a job may lose its worker %i times', async (maxAttempts, allowed) => {
    const process = vi.fn(() => Promise.resolve());
    const onExhausted = vi.fn<(job: unknown, error: unknown) => Promise<void>>(() =>
      Promise.resolve(),
    );
    const processor = build({ maxAttempts, process, onExhausted });
    await processor(fakeJob(allowed + 1, undefined, allowed), 'tok');
    expect(process).toHaveBeenCalledTimes(1);
    expect(onExhausted).not.toHaveBeenCalled();
    await processor(fakeJob(allowed + 2, undefined, allowed + 1), 'tok');
    expect(process).toHaveBeenCalledTimes(1);
    expect(onExhausted).toHaveBeenCalledTimes(1);
    expect(onExhausted.mock.calls[0]?.[1]).toMatchObject({ code: 'EVENT_JOB_STALLED' });
    // BullMQ ends a job before its record is written, so its own limit never comes first
    expect(captured.maxStalledCount).toBeGreaterThan(allowed);
  });

  test('a job past the limit whose record cannot be written is delivered again, and is not run then either', async () => {
    const process = vi.fn(() => Promise.resolve());
    const onExhausted = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('postgres down'))
      .mockResolvedValue(undefined);
    const processor = build({ maxAttempts: 8, process, onExhausted });
    const job = fakeJob(5, undefined, 4);
    await expect(processor(job, 'tok')).rejects.toBeInstanceOf(DelayedError);
    await expect(processor(job, 'tok')).resolves.toBeUndefined();
    expect(onExhausted).toHaveBeenCalledTimes(2);
    expect(process).not.toHaveBeenCalled();
  });

  test('a job that BullMQ itself ended is recorded as EVENT_JOB_STALLED, any other failure as it is', async () => {
    const onExhausted = vi.fn<(job: unknown, error: unknown) => Promise<void>>(() =>
      Promise.resolve(),
    );
    build({ onExhausted, maxAttempts: 8 });
    captured.failed?.({ ...fakeJob(5), deferredFailure: 'job stalled' }, new Error('job stalled'));
    const other = new Error('could not be delayed');
    captured.failed?.(fakeJob(5), other);
    await Promise.resolve();
    expect(onExhausted.mock.calls[0]?.[0]).toMatchObject({ id: 'job-1', attempt: 5 });
    expect(onExhausted.mock.calls[0]?.[1]).toMatchObject({ code: 'EVENT_JOB_STALLED' });
    expect(onExhausted.mock.calls[1]?.[1]).toBe(other);
  });
});
