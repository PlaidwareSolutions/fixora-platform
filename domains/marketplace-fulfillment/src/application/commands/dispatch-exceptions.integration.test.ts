import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  composeFulfillmentApplication,
  createPendingTransitionSink,
} from '../../contracts/application.js';
import {
  createRequestWithCandidates,
  evaluatedAt,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import { makeOffer, toOffering } from '../../infrastructure/repositories/rules.test-support.js';
import { strangersOnly } from './application.test-support.js';

/**
 * F3 of the FIX-FUL-002 fix round: `ListOpenDispatchExceptions` filters in SQL. Own file, own empty
 * database, so the 50-row page is exactly the rows these tests create.
 */
describe('ListOpenDispatchExceptions (F3)', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ request_id: `req-${randomUUID()}`, correlation_id: randomUUID() }, () =>
      bare(work),
    );
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
    level: 'debug',
  });
  const app = (clock: () => Date = () => evaluatedAt) =>
    composeFulfillmentApplication({
      logger,
      database: db(),
      clock,
      jobParties: strangersOnly,
      transitions: createPendingTransitionSink(),
    });
  const tech = '00000000-0000-4000-8000-000000000001';
  const expiry = new Date(evaluatedAt.getTime() + 3_600_000);

  async function offeringWithOffer(expiresAt: Date): Promise<string> {
    const request = await inTx((tx) => createRequestWithCandidates(tx, [tech]));
    await inTx((tx) => toOffering(tx, request.id));
    const candidate = (await app().queries.getMatchCandidates(request.id))[0];
    if (candidate === undefined) throw new Error('no candidate');
    await inTx((tx) => makeOffer(tx, request.id, candidate.id, expiresAt));
    return request.id;
  }

  test('51 offering requests with a live offer never crowd a newer manual-dispatch request out of the page', async () => {
    for (let i = 0; i < 51; i += 1) await offeringWithOffer(expiry);
    const manual = await inTx((tx) => createRequestWithCandidates(tx, [tech]));
    await inTx((tx) => toOffering(tx, manual.id));
    await inTx((tx) =>
      app().commands.escalateManualDispatch(tx, {
        actor: { type: 'user', userId: randomUUID() },
        operationId: randomUUID(),
        requestId: manual.id,
        reasonCode: 'TECHNICIAN_UNRESPONSIVE',
      }),
    );
    const list = await app().queries.listOpenDispatchExceptions();
    expect(list.map((e) => e.service_request_id)).toEqual([manual.id]);
  });

  test('an offering request whose only offer has expired is listed; one still live is not', async () => {
    const expired = await offeringWithOffer(new Date(evaluatedAt.getTime() + 600_000));
    const later = () => new Date(evaluatedAt.getTime() + 1_200_000);
    const ids = (await app(later).queries.listOpenDispatchExceptions()).map(
      (e) => e.service_request_id,
    );
    expect(ids).toContain(expired);
    // before its expiry the same request is not an exception
    const before = (await app().queries.listOpenDispatchExceptions()).map(
      (e) => e.service_request_id,
    );
    expect(before).not.toContain(expired);
  });
});
