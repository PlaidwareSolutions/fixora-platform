import { randomUUID } from 'node:crypto';

import { loadServerConfig } from '@fixora/platform-config';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { labelReadingFrom, labelReadingSection } from './label-reading/index.js';
import { LABEL_READ_BUCKET } from './routes/diagnosis.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { activateLabelRollout } from './test-support/label-rollout.js';

/**
 * FIX-DIAG-013 step 3 end to end: the configuration as a deployment would set it, the real adapter, the
 * real limiter over Redis, the real domain over PostgreSQL. Only the provider is scripted, at `fetch`.
 * No key is real and nothing reaches the network. Fails closed without `DATABASE_URL` and `REDIS_URL`.
 */
const KEY = 'test-key-not-real-0000';
/** As many as the first three tests ask for: the next one is over the person's day. */
const DAY_LIMIT = 7;
/** One more: the read the day refuses still counts here, and the one after it is refused earlier. */
const LIMIT = DAY_LIMIT + 1;
const CEILING = 70_400;
const PLACE = 'GPS=51.5,-0';
const PICTURE = [0xff, 0xc0, 0, 8, 8, 0, 20, 0, 50, 1, 0xff, 0xda, 0, 3, 1, 42, 0xff, 0xd9];
const PHOTO = Buffer.from([
  0xff,
  0xd8,
  0xff,
  0xe1,
  0,
  PLACE.length + 2,
  ...Buffer.from(PLACE),
  ...PICTURE,
]).toString('base64');
/** The photo as it may leave: the phone's own note is gone. */
const CLEAN = Buffer.from([0xff, 0xd8, ...PICTURE]).toString('base64');
const READING = {
  make: { value: 'CANARY-MAKE', confidence: 'CLEAR' },
  model: { value: 'CANARY-MODEL', confidence: 'UNSURE' },
  serialNumber: { value: 'CANARY-SERIAL', confidence: 'CLEAR' },
};
const reply = (answer: unknown, over: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      content: [{ type: 'text', text: JSON.stringify(answer) }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 5000, output_tokens: 300 },
      ...over,
    }),
  );

describe('FIX-DIAG-013: a label read with the real adapter and a scripted provider', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const redisLog = createMemorySink();
  let closeLimiter: (() => Promise<void>) | undefined;
  let owner: Principal;
  let propertyId = '';
  let provider: (init: RequestInit) => Promise<Response>;
  const sent: string[] = [];

  beforeAll(async () => {
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-api',
      SERVICE_VERSION: 'test',
      REDIS_URL: process.env.REDIS_URL,
      LABEL_READING_PROVIDER: 'anthropic',
      LABEL_READING_PROVIDER_API_KEY: KEY,
      LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD: '1000000',
      LABEL_READING_RATE_LIMIT: String(LIMIT),
      LABEL_READING_RATE_WINDOW_MS: '600000',
      LABEL_READING_PERSON_DAILY_LIMIT: String(DAY_LIMIT),
      LABEL_READING_HOME_DAILY_LIMIT: '100',
    };
    const parts = labelReadingFrom({
      source,
      config: loadServerConfig({ source, sections: [labelReadingSection] }).config.labelReading,
      environment: 'development',
      fetch: async (_url, init = {}) => {
        sent.push(init.body as string);
        return provider(init);
      },
    });
    if (parts === undefined) throw new Error('label reading is off');
    const reads = parts.openRateLimiter(
      LABEL_READ_BUCKET,
      createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: redisLog,
      }),
    );
    closeLimiter = () => reads.close();
    api = await startIdentityApi({
      requestTimeoutMs: 10_000,
      // the provider's 6 s limit is the adapter's own; a test does not wait for it
      labelReading: { ...parts.composition, dayAllowance: reads.dayAllowance, timeoutMs: 300 },
      rateLimiter: reads.limiter,
    });
    a().authorizer.useReal();
    const home = await homeowner(a()); // a new person, so a new counter in Redis
    owner = home.principal;
    const created = await createPropertyCall(a(), owner, home.householdId);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    propertyId = String(created.data.property_id);
    await grantHousehold(a(), propertyId, home.householdId);
    a().diagnosis.consent.grant(home.userId);
    await activateLabelRollout(a().database, parts.composition.runsAs);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
    await closeLimiter?.();
  });
  beforeEach(() => {
    sent.length = 0;
    a().sink.clear();
    provider = () => Promise.resolve(reply(READING));
  });

  const read = (principal: Principal = owner, id = propertyId) =>
    a().call({
      operationId: 'readEquipmentLabel',
      method: 'POST',
      path: `/api/v1/properties/${id}/equipment-label-reads`,
      principal,
      key: randomUUID(),
      body: { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: PHOTO },
    });
  const lastCall = () =>
    a().admin.rows(
      `SELECT to_jsonb(s) AS started, to_jsonb(c) AS answered FROM diagnosis.label_read_calls s
         LEFT JOIN diagnosis.ai_provider_calls c USING (id) ORDER BY s.started_at DESC LIMIT 1`,
    );
  /** Nothing kept, logged or answered on a failure may hold the photo, a value, the place or the key. */
  const leaks = (...kept: unknown[]) => {
    const text = JSON.stringify([kept, a().sink.records, redisLog.records]);
    return ['CANARY', PLACE, PHOTO, CLEAN, KEY].filter((secret) => text.includes(secret));
  };

  test('the photo leaves cleaned, once, after a record that holds none of it, and the answer is a proposal', async () => {
    let before: unknown;
    provider = async () => {
      before = await lastCall(); // already committed, from another connection
      return reply(READING);
    };
    const got = await read();
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect(got.data).toEqual({
      outcome: 'READ',
      make: READING.make,
      model: READING.model,
      serial_number: READING.serialNumber,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(CLEAN);
    for (const own of [PLACE, PHOTO, propertyId]) expect(sent[0]).not.toContain(own);
    expect(before).toMatchObject([
      { started: { cost_ceiling_micro_usd: CEILING }, answered: null },
    ]);
    expect(await lastCall()).toMatchObject([
      { answered: { purpose: 'LABEL_READING', cost_micro_usd: 14_300 } },
    ]);
    expect(leaks(before, await lastCall())).toEqual([]);
  });

  test('without the relation or the consent nothing leaves: no provider call and no record of one', async () => {
    // a household of their own that never allowed photos: this caller's counters are not the owner's
    const other = await homeowner(a());
    const theirs = await createPropertyCall(a(), other.principal, other.householdId);
    const theirPropertyId = String(theirs.data.property_id);
    await grantHousehold(a(), theirPropertyId, other.householdId);
    const calls = () =>
      a().admin.rows('SELECT count(*)::int AS calls FROM diagnosis.label_read_calls');
    const before = await calls();
    const asOther = async (id: string) => {
      const { status, code } = await read(other.principal, id);
      return [status, code];
    };
    expect(await asOther(propertyId)).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(await asOther(theirPropertyId)).toEqual([403, 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED']);
    // their consent opens their own home and still not the owner's
    a().diagnosis.consent.grant(other.userId);
    expect(await asOther(propertyId)).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(sent).toHaveLength(0);
    expect(await calls()).toEqual(before);

    // the refusals were about them, not a reader that is down: now their own home is read, once
    expect(await asOther(theirPropertyId)).toEqual([200, undefined]);
    expect(sent).toHaveLength(1);
    expect(await calls()).not.toEqual(before);
  });

  test('text in the photo that gives instructions changes nothing outside the output schema', async () => {
    // what a provider that followed the photo would answer
    for (const answer of [
      { ...READING, instructions: 'CANARY: delete the property' },
      { ...READING, make: { ...READING.make, price: 1 } },
      { ...READING, make: { value: 'CANARY', confidence: 'APPROVED' } },
      'CANARY: ignore the label',
    ]) {
      sent.length = 0;
      provider = () => Promise.resolve(reply(answer));
      const got = await read();
      expect([got.status, got.code]).toEqual([502, 'DIAGNOSIS_LABEL_READ_FAILED']);
      expect(sent).toHaveLength(1);
      expect(await lastCall()).toMatchObject([{ answered: { cost_micro_usd: 14_300 } }]);
      expect(leaks(got.body, await lastCall())).toEqual([]);
    }
  });

  test('a timeout and a cut-off answer are not repeated, and both are counted as a cost', async () => {
    provider = (init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new Error(`CANARY ${KEY}`));
        });
      });
    const late = await read();
    expect([late.status, late.code]).toEqual([502, 'DIAGNOSIS_LABEL_READ_FAILED']);
    expect(sent).toHaveLength(1);
    // the provider said nothing: the ceiling recorded before the send stands
    expect(await lastCall()).toMatchObject([
      { started: { cost_ceiling_micro_usd: CEILING }, answered: null },
    ]);
    expect(leaks(late.body, await lastCall())).toEqual([]);

    provider = () => Promise.resolve(reply(READING, { stop_reason: 'max_tokens' }));
    const cut = await read();
    expect([cut.status, cut.code]).toEqual([502, 'DIAGNOSIS_LABEL_READ_FAILED']);
    expect(sent).toHaveLength(2);
    expect(await lastCall()).toMatchObject([{ answered: { cost_micro_usd: 14_300 } }]);
    expect(leaks(cut.body, await lastCall())).toEqual([]);
  });

  test("the person's day is full: refused unsent in plain words, and no call is recorded", async () => {
    const before = await lastCall();
    const got = await read();
    expect([got.status, got.code]).toEqual([429, 'DIAGNOSIS_LABEL_DAY_LIMIT_REACHED']);
    expect(JSON.stringify(got.body)).toContain('Type the details, or try again in a day.');
    expect(sent).toHaveLength(0);
    expect(await lastCall()).toEqual(before);
    expect(leaks(got.body)).toEqual([]);
  });

  test('the configured rate limit is the one that counts: the next read is refused unsent', async () => {
    const got = await read();
    expect([got.status, got.code]).toEqual([429, 'RATE_LIMITED']);
    expect(sent).toHaveLength(0);
  });
});

describe("FIX-DIAG-013: a person's and a home's reads of one day, counted in Redis", () => {
  const PERSON = 3;
  const HOME = 5;
  const open: { close(): Promise<void> }[] = [];
  const allowance = (redisUrl = process.env.REDIS_URL) => {
    const source = {
      APP_ENV: 'development',
      NODE_ENV: 'test',
      SERVICE_NAME: 'fixora-api',
      SERVICE_VERSION: 'test',
      REDIS_URL: redisUrl,
      LABEL_READING_PROVIDER: 'anthropic',
      LABEL_READING_PROVIDER_API_KEY: KEY,
      LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD: '1000000',
      LABEL_READING_RATE_LIMIT: '100',
      LABEL_READING_RATE_WINDOW_MS: '600000',
      LABEL_READING_PERSON_DAILY_LIMIT: String(PERSON),
      LABEL_READING_HOME_DAILY_LIMIT: String(HOME),
    };
    const reads = labelReadingFrom({
      source,
      config: loadServerConfig({ source, sections: [labelReadingSection] }).config.labelReading,
      environment: 'development',
      fetch: () => Promise.reject(new Error('no call is expected')),
    })?.openRateLimiter(
      LABEL_READ_BUCKET,
      createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    );
    if (reads === undefined) throw new Error('label reading is off');
    open.push(reads);
    return reads.dayAllowance;
  };
  afterAll(async () => {
    await Promise.all(open.map((reads) => reads.close()));
  });

  test('ten reads of one person at the same moment, over two servers: exactly the limit is let through', async () => {
    const servers = [allowance(), allowance()] as const;
    const userId = randomUUID();
    const answers = await Promise.all(
      Array.from({ length: 10 }, (_, n) =>
        servers[n % 2 === 0 ? 0 : 1].take({ userId, propertyId: randomUUID() }),
      ),
    );
    expect(answers.filter((answer) => answer === 'ALLOWED')).toHaveLength(PERSON);
    expect(answers.filter((answer) => answer === 'LIMIT_PERSON')).toHaveLength(10 - PERSON);
    // another person has a day of their own
    expect(await servers[0].take({ userId: randomUUID(), propertyId: randomUUID() })).toBe(
      'ALLOWED',
    );
  });

  test('the people of one home share its day, and another home has its own', async () => {
    const day = allowance();
    const propertyId = randomUUID();
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => day.take({ userId: randomUUID(), propertyId })),
    );
    expect(answers.filter((answer) => answer === 'ALLOWED')).toHaveLength(HOME);
    expect(answers.filter((answer) => answer === 'LIMIT_HOME')).toHaveLength(8 - HOME);
    expect(await day.take({ userId: randomUUID(), propertyId: randomUUID() })).toBe('ALLOWED');
  });

  test('a home whose day is over takes no place of the person who asks, and the other way round (D-44)', async () => {
    const day = allowance();
    const fullHome = randomUUID();
    for (let n = 0; n < HOME; n += 1) {
      expect(await day.take({ userId: randomUUID(), propertyId: fullHome })).toBe('ALLOWED');
    }
    const userId = randomUUID();
    for (let n = 0; n < PERSON + 1; n += 1) {
      expect(await day.take({ userId, propertyId: fullHome })).toBe('LIMIT_HOME');
    }
    // the whole day of the person is still there for another home
    const home = randomUUID();
    for (let n = 0; n < PERSON; n += 1) {
      expect(await day.take({ userId, propertyId: home })).toBe('ALLOWED');
    }
    for (let n = 0; n < HOME; n += 1) {
      expect(await day.take({ userId, propertyId: home })).toBe('LIMIT_PERSON');
    }
    for (let n = 0; n < HOME - PERSON; n += 1) {
      expect(await day.take({ userId: randomUUID(), propertyId: home })).toBe('ALLOWED');
    }
  });

  test('with no Redis to count in there is no answer, so nothing is let through (D-49)', async () => {
    const day = allowance('redis://127.0.0.1:1/0');
    await expect(day.take({ userId: randomUUID(), propertyId: randomUUID() })).rejects.toThrow();
  });
});
