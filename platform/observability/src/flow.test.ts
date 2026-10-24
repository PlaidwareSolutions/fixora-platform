/**
 * AC-01: a test flow preserves correlation context across the boundaries the Architecture
 * Constitution section 22 names, client -> API -> transaction -> outbox -> worker, simulated in
 * one process: an inbound request with a client-supplied journey, the ambient context of the
 * request, nested asynchronous work, the correlation pair handed to a carrier the way an outbox
 * row or job payload stores it, and a separate worker unit that continues the journey.
 */
import { setTimeout as sleep } from 'node:timers/promises';

import { AppError, defineError } from '@fixora/platform-errors';
import { FakeClock } from '@fixora/test-utils';
import { describe, expect, test } from 'vitest';

import { extendContext, getContext, runWithContext } from './async-context.js';
import { type CorrelationIds, continueCorrelation, createRequestContext } from './context.js';
import { describeError } from './describe-error.js';
import { correlationHeaders, readCorrelationHeaders } from './http.js';
import { createLogger } from './logger.js';
import { createMemorySink } from './sinks.js';

const NOT_A_REAL_SECRET = 'not-a-real-secret-value';

const DISPATCH_FAILED = defineError({
  code: 'OUTBOX_DISPATCH_FAILED',
  category: 'QUEUE',
  status: 503,
  retryable: true,
  message: 'The event could not be dispatched.',
  owner: 'FIX-EVT-003',
});

describe('AC-01: correlation context across HTTP and async boundaries', () => {
  test('request -> nested async work -> carrier -> worker, with isolation from unrelated lines', async () => {
    const sink = createMemorySink();
    const clock = new FakeClock('2026-09-29T12:00:00.000Z');
    const api = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'v1', environment: 'staging' },
      sink,
      level: 'debug',
      now: () => clock.now(),
    });
    const worker = createLogger({
      identity: { service_name: 'fixora-worker', service_version: 'v1', environment: 'staging' },
      sink,
      level: 'debug',
      now: () => clock.now(),
    });

    // 1. The client already has a journey and sends its correlation identifier but no request id.
    const inbound = { 'x-correlation-id': 'journey-abc' } as Record<string, string | undefined>;
    const created = createRequestContext(
      readCorrelationHeaders((name) => inbound[name]),
      {
        generateId: () => 'req-1',
      },
    );
    expect(created.generated).toEqual(['request_id']);
    const request = created.context;

    // 2. The request runs in its ambient context; nested async work inherits it and extends it.
    const carrier: CorrelationIds = await runWithContext(request, async () => {
      api.info('request received');
      await sleep(1);
      await extendContext({ work_order_id: 'wo-7' }, async () => {
        await Promise.resolve();
        api.debug('scope change approved', { scope_version_id: 'sv-2' });
      });
      // 3. Committing the transaction stores the pair on the outbox row (Data Architecture 12).
      const stored = continueCorrelation(request, { causation_id: request.request_id });
      api.info('outbox row written', {
        event_type: 'fixora.service_execution.scope_change_approved',
      });
      expect(correlationHeaders(request)).toEqual({
        'x-request-id': 'req-1',
        'x-correlation-id': 'journey-abc',
      });
      return stored;
    });
    expect(getContext()).toBeUndefined();
    expect(carrier).toEqual({ correlation_id: 'journey-abc', causation_id: 'req-1' });

    // An unrelated line between the two units carries no identifiers.
    api.warn('unrelated housekeeping');

    // 4. The worker picks the row up as a job and continues the journey in its own unit.
    await runWithContext(
      { ...carrier, job_id: 'job-42', job_type: 'outbox.dispatch', attempt: 1 },
      async () => {
        await sleep(1);
        worker.info('job started');
        try {
          throw new AppError(DISPATCH_FAILED, {
            details: { event_id: 'evt-9' },
            cause: new Error(`redis://:${NOT_A_REAL_SECRET}@cache refused`),
          });
        } catch (caught) {
          worker.error('job failed', { ...describeError(caught), duration_ms: 12 });
        }
      },
    );

    const [received, approved, written, unrelated, started, failed] = sink.records;
    expect(sink.records).toHaveLength(6);

    for (const record of [received, approved, written]) {
      expect(record).toMatchObject({
        service_name: 'fixora-api',
        request_id: 'req-1',
        correlation_id: 'journey-abc',
      });
      expect(record).not.toHaveProperty('causation_id');
    }
    expect(approved).toMatchObject({ work_order_id: 'wo-7', scope_version_id: 'sv-2' });
    expect(written).not.toHaveProperty('work_order_id');

    expect(unrelated).not.toHaveProperty('request_id');
    expect(unrelated).not.toHaveProperty('correlation_id');

    for (const record of [started, failed]) {
      expect(record).toMatchObject({
        service_name: 'fixora-worker',
        correlation_id: 'journey-abc',
        causation_id: 'req-1',
        job_id: 'job-42',
        job_type: 'outbox.dispatch',
        attempt: 1,
      });
      expect(record).not.toHaveProperty('request_id');
    }
    expect(failed).toMatchObject({
      level: 'error',
      error_code: 'OUTBOX_DISPATCH_FAILED',
      duration_ms: 12,
      error: {
        code: 'OUTBOX_DISPATCH_FAILED',
        category: 'QUEUE',
        status: 503,
        retryable: true,
        owner: 'FIX-EVT-003',
        message: 'The event could not be dispatched.',
        details: { event_id: 'evt-9' },
      },
    });
    const serialised = JSON.stringify(sink.records);
    for (const leak of [NOT_A_REAL_SECRET, 'refused', '"cause"', '"stack"']) {
      expect(serialised).not.toContain(leak);
    }
  });

  test('two concurrent requests keep their own identifiers on every line', async () => {
    const sink = createMemorySink();
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'v1', environment: 'development' },
      sink,
    });
    const handle = (id: string, delay: number): Promise<void> =>
      runWithContext({ request_id: `req-${id}`, correlation_id: `journey-${id}` }, async () => {
        logger.info('start');
        await sleep(delay);
        await extendContext({ property_id: `prop-${id}` }, async () => {
          await sleep(delay);
          logger.info('middle');
        });
        logger.info('end');
      });
    await Promise.all([handle('a', 3), handle('b', 1)]);
    expect(sink.records).toHaveLength(6);
    for (const record of sink.records) {
      const id = typeof record.request_id === 'string' ? record.request_id.slice(-1) : '';
      expect(record.correlation_id).toBe(`journey-${id}`);
      if (record.message === 'middle') expect(record.property_id).toBe(`prop-${id}`);
      else expect(record).not.toHaveProperty('property_id');
    }
  });
});
