import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { LABEL_READ_BUCKET } from './routes/diagnosis.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { ROOM_FOR_THE_DAY, createScriptedLabelReader } from './test-support/label-reader.js';
import { LABEL_RUNS_AS, activateLabelRollout } from './test-support/label-rollout.js';

/**
 * FIX-DIAG-013 step 3: how much memory label reads hold, measured over HTTP on the real route. CI runs
 * it with one tiny photo, only to show that it still works. The measurement is the same file with
 * `LABEL_PHOTO_BYTES` and `LABEL_READS` (`pnpm --filter @fixora/api measure:label-read`), one process
 * per pair, because the peak of a process never falls again. It asserts no number of bytes.
 *
 * The reader does what a provider adapter does: it writes the photo as base64 into one JSON text and
 * holds it until every read has arrived. The photos are made and sent by another process.
 */
const wanted = (name: string, otherwise: number): number => {
  const value = Number(process.env[name] ?? otherwise);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} is a number above 0`);
  return value;
};
const PHOTO_BYTES = wanted('LABEL_PHOTO_BYTES', 10_000);
const READS = wanted('LABEL_READS', 1);
const MIB = 1024 * 1024;

setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;
const inUse = (): number => {
  collect();
  const { heapUsed, external } = process.memoryUsage();
  return heapUsed + external;
};
const highest = (): number => process.resourceUsage().maxRSS * 1024;

/** Sends the reads at once and prints their statuses: a JPEG header, then bytes that do not repeat. */
const SENDER = `
  const { randomBytes, randomUUID } = require('node:crypto');
  const [url, token, size, reads] = process.argv.slice(1);
  const head = Buffer.from([0xff,0xd8,0xff,0xc0,0,8,8,0,20,0,50,1,0xff,0xda,0,3,1]);
  const scan = randomBytes(Number(size) - head.length - 2).map((b) => (b === 0xff ? 0 : b));
  const photo = Buffer.concat([head, scan, Buffer.from([0xff,0xd9])]).toString('base64');
  const body = JSON.stringify({ purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: photo });
  const read = () => fetch(url, { method: 'POST', body, headers: { authorization: 'Bearer ' + token,
    'content-type': 'application/json', 'idempotency-key': randomUUID() } }).then((r) => r.status);
  Promise.all(Array.from({ length: Number(reads) }, read)).then((all) => console.log(JSON.stringify(all)));
`;

describe('FIX-DIAG-013: the memory a label read holds', () => {
  let api: IdentityApi | undefined;
  let held: number | undefined;
  const everyRead = Promise.withResolvers<undefined>();
  const requests: string[] = [];

  beforeAll(async () => {
    api = await startIdentityApi({
      requestTimeoutMs: 60_000,
      rateLimiter: {
        buckets: [LABEL_READ_BUCKET],
        hit: () => Promise.resolve({ outcome: 'allowed' }),
      },
      labelReading: {
        reader: createScriptedLabelReader(async (photo) => {
          const image = Buffer.from(photo.bytes).toString('base64');
          requests.push(JSON.stringify({ image }));
          if (requests.length === READS) {
            held = inUse();
            everyRead.resolve(undefined);
          }
          await everyRead.promise;
          return { make: null, model: null, serialNumber: null };
        }),
        maxPhotoBytes: PHOTO_BYTES,
        maxPhotoPixels: 1000,
        maxPhotoSidePixels: 1000,
        timeoutMs: 50_000,
        maxReadsAtOnce: READS,
        callCostCeilingMicroUsd: 1,
        monthlySpendLimitMicroUsd: 1000,
        ...ROOM_FOR_THE_DAY,
        runsAs: LABEL_RUNS_AS,
      },
    });
    api.authorizer.useReal();
    await activateLabelRollout(api.database);
  }, 180_000);
  afterAll(() => api?.close());

  test(`${String(READS)} read(s) of ${String(PHOTO_BYTES)} bytes at once`, async () => {
    if (api === undefined) throw new Error('api not started');
    const owner = await homeowner(api);
    const created = await createPropertyCall(api, owner.principal, owner.householdId);
    expect(created.status).toBe(201);
    const propertyId = String(created.data.property_id);
    await grantHousehold(api, propertyId, owner.householdId);
    api.diagnosis.consent.grant(owner.userId);

    const before = inUse();
    const peakBefore = highest();
    const { stdout } = await promisify(execFile)(process.execPath, [
      '-e',
      SENDER,
      `${api.base}/api/v1/properties/${propertyId}/equipment-label-reads`,
      owner.principal.token,
      String(PHOTO_BYTES),
      String(READS),
    ]);
    expect(JSON.parse(stdout)).toEqual(Array.from({ length: READS }, () => 200));
    const all = PHOTO_BYTES * READS;
    const times = (bytes: number): string => `${(bytes / all).toFixed(1)} times the photos`;
    const grown = highest() - peakBefore;
    const line = (bytes: number): string => `${(bytes / MIB).toFixed(1)} MiB, ${times(bytes)}`;
    process.stdout.write(
      [
        `label read memory: ${String(READS)} at once, ${(PHOTO_BYTES / MIB).toFixed(1)} MiB each`,
        `  held while the provider answers: ${line((held ?? 0) - before)}`,
        `  highest resident growth: ${line(grown)}`,
        `  highest resident memory of this test process: ${(highest() / MIB).toFixed(0)} MiB`,
        '',
      ].join('\n'),
    );
    // with CI's one tiny photo the difference is noise: the figure is for a person to read
    expect(held).toBeDefined();
  }, 120_000);
});
