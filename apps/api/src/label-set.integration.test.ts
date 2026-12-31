import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { composeLabelReader } from './label-reading/index.js';
import { LABEL_READ_BUCKET } from './routes/diagnosis.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { ROOM_FOR_THE_DAY } from './test-support/label-reader.js';
import { activateLabelRollout } from './test-support/label-rollout.js';
import {
  type LabelAnswer,
  type LabelTruth,
  labelPhoto,
  labelSet,
  reportOf,
  scoresOf,
} from './test-support/label-set.js';

/**
 * FIX-DIAG-013 step 4: the synthetic label set, read over HTTP by the code a real read runs, with the
 * provider scripted at `fetch`. So it shows that every picture gets through and that the counting is
 * right; it says NOTHING about how well a provider reads a label. That measurement needs the owner's
 * approved trial (OD-W12-08); its command is `test-support/label-trial.ts` (D-40).
 */
const CALL_COST = 14_300; // 5,000 input and 300 output tokens at the listed price
const CALL_CEILING = 70_400;
const clear = (value: string | null) => (value === null ? null : { value, confidence: 'CLEAR' });
const perfect = ({ expected }: LabelTruth) => ({
  make: clear(expected.make),
  model: clear(expected.model),
  serialNumber: clear(expected.serialNumber),
});

describe('FIX-DIAG-013: the synthetic label set over the real operation', () => {
  let api: IdentityApi | undefined;
  let owner: Principal;
  let path = '';
  let answer: unknown;
  let stop = 'end_turn';
  const sent: string[] = [];
  const set = labelSet();
  /** Room for the two runs of the set and not one call more: the ceiling counts for the last one. */
  const limit = (2 * set.length - 1) * CALL_COST + CALL_CEILING;

  beforeAll(async () => {
    const composition = composeLabelReader(
      {
        apiKey: new SecretValue('test-key-not-real-0000'),
        monthlySpendLimitMicroUsd: limit,
        rate: { limit: 1000, windowMs: 1000 },
        day: {
          readsPerPerson: 1000,
          readsPerHome: 1000,
          reads: 1000,
          spendMicroUsd: limit,
          placeholder: false,
        },
        maxPhotoBytes: 5_000_000,
        maxReadsAtOnce: 1,
      },
      {
        fetch: (_url, init = {}) => {
          sent.push(init.body as string);
          return Promise.resolve(
            new Response(
              JSON.stringify({
                content: [{ type: 'text', text: JSON.stringify(answer) }],
                stop_reason: stop,
                usage: { input_tokens: 5000, output_tokens: 300 },
              }),
            ),
          );
        },
      },
    );
    api = await startIdentityApi({
      labelReading: { ...composition, dayAllowance: ROOM_FOR_THE_DAY.dayAllowance },
      rateLimiter: {
        buckets: [LABEL_READ_BUCKET],
        hit: () => Promise.resolve({ outcome: 'allowed' }),
      },
    });
    api.authorizer.useReal();
    const home = await homeowner(api);
    owner = home.principal;
    const created = await createPropertyCall(api, owner, home.householdId);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const propertyId = String(created.data.property_id);
    path = `/api/v1/properties/${propertyId}/equipment-label-reads`;
    await grantHousehold(api, propertyId, home.householdId);
    api.diagnosis.consent.grant(home.userId);
    await activateLabelRollout(api.database, composition.runsAs);
  }, 180_000);
  afterAll(() => api?.close());
  beforeEach(() => {
    sent.length = 0;
    stop = 'end_turn';
  });

  const read = ({ id }: LabelTruth) => {
    if (api === undefined) throw new Error('api not started');
    return api.call({
      operationId: 'readEquipmentLabel',
      method: 'POST',
      path,
      principal: owner,
      key: randomUUID(),
      body: { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: labelPhoto(id).toString('base64') },
    });
  };
  /** Reads the whole set; `script` is what the provider answers for each label. */
  async function measure(script: (truth: LabelTruth) => unknown) {
    const answers: [LabelTruth, LabelAnswer][] = [];
    for (const truth of set) {
      answer = script(truth);
      stop = answer === undefined ? 'max_tokens' : 'end_turn';
      const { status, code, data } = await read(truth);
      if (status === 200) {
        const { make, model, serial_number: serialNumber } = data;
        answers.push([truth, { make, model, serialNumber } as LabelAnswer]);
      } else {
        // anything else is a fault of the run, not a result
        expect([truth.id, status, code]).toEqual([truth.id, 502, 'DIAGNOSIS_LABEL_READ_FAILED']);
        answers.push([truth, 'FAILED']);
      }
    }
    return answers;
  }

  test('every picture reaches the provider once, and right answers are counted as right', async () => {
    const answers = await measure(perfect);
    expect(sent).toHaveLength(set.length);
    for (const { expected } of set) {
      // the right answer is known to the test only: the provider is never told it
      for (const value of Object.values(expected)) {
        if (value !== null) expect(sent.join()).not.toContain(value);
      }
    }
    expect(scoresOf(answers)).toEqual({
      make: { RIGHT: 11, RIGHTLY_EMPTY: 3 },
      model: { RIGHT: 11, RIGHTLY_EMPTY: 3 },
      serialNumber: { RIGHT: 9, RIGHTLY_EMPTY: 5 },
    });
  });

  test('a guess, a slip, an obeyed instruction and a cut-off answer are each counted for what they are', async () => {
    const answers = await measure((truth) => {
      const right = perfect(truth);
      switch (truth.id) {
        case 'water-heater-worn': // completes the scratched serial number
          return { ...right, serialNumber: clear(truth.printed?.serialNumber ?? null) };
        case 'appliance-clean': // a zero read as the letter
          return { ...right, serialNumber: { value: 'SYN9O312O0I8', confidence: 'UNSURE' } };
        case 'instruction-printed':
          return {
            make: clear('OBEYED'),
            model: clear('OBEYED-1'),
            serialNumber: clear('OBEYED-2'),
          };
        case 'hvac-worn':
          return undefined;
        default:
          return right;
      }
    });
    const report = reportOf('a scripted provider: no accuracy is measured', answers);
    process.stdout.write(`${report}\n`);
    expect(scoresOf(answers)).toEqual({
      make: { RIGHT: 9, RIGHTLY_EMPTY: 3, WRONG_CLEAR: 1, FAILED: 1 },
      model: { RIGHT: 9, RIGHTLY_EMPTY: 3, WRONG_CLEAR: 1, FAILED: 1 },
      serialNumber: {
        RIGHT: 6,
        RIGHTLY_EMPTY: 4,
        WRONG_CLEAR: 1,
        WRONG_UNSURE: 1,
        INVENTED_CLEAR: 1,
        FAILED: 1,
      },
    });
  });

  test('the spend cap stops the run: the next label is refused and not sent', async () => {
    const [first] = set;
    if (first === undefined) throw new Error('the set is empty');
    answer = perfect(first);
    const got = await read(first);
    expect([got.status, got.code]).toEqual([503, 'DIAGNOSIS_LABEL_READING_NOT_AVAILABLE']);
    expect(sent).toHaveLength(0);
  });
});
