import type { AuditEventInput } from '@fixora/platform-audit';
import type { Database } from '@fixora/platform-database';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  type DiagnosisApplicationOptions,
  type LabelReadingComposition,
  type ReadEquipmentLabelInput,
  createDiagnosisApplication,
  createStaticMediaConsent,
} from '../../contracts/application.js';
import { createScriptedLabelReader } from '../ports/label-reader.test-support.js';

const USER = '00000000-0000-4000-8000-000000000001';
const PROPERTY = '00000000-0000-4000-8000-000000000002';
const PHOTO = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0, 20, 0, 50, 1, 0xff, 0xda, 0, 3, 1, 42, 0xff, 0xd9,
]).toString('base64');
const BODY = { purpose: 'HOMEOWNER_EQUIPMENT', photo_base64: PHOTO };
const SERIAL = 'CANARY-SERIAL-77';

const ID = (n: number) => `00000000-0000-4000-8000-0000000000${String(n)}`;
const LIMITS = {
  maxPhotoBytes: 1000,
  maxPhotoPixels: 1000,
  maxPhotoSidePixels: 1000,
  timeoutMs: 1000,
  maxReadsAtOnce: 1,
  callCostCeilingMicroUsd: 500,
  monthlySpendLimitMicroUsd: 10_000,
  dailySpendLimitMicroUsd: 5000,
  dailyReadLimit: 5,
  runsAs: { providerKey: 'provider', modelKey: 'model', promptChecksum: 'a'.repeat(64) },
};

interface Stored {
  readonly active: boolean;
  /** The month's money. */
  readonly spent: number;
  /** The day's money and reads. */
  readonly today?: number;
  readonly reads?: number;
}

/** What the database answers a label read, by the table the statement names and the period it asks. */
function rowsOf(sql: string, over: Stored, values: readonly unknown[]) {
  const at = { created_at: new Date(0) };
  if (sql.includes('diagnosis.ai_rollouts')) {
    const active = { model_version_id: ID(21), prompt_version_id: ID(22), rule_version_id: ID(23) };
    return over.active ? [{ ...at, ...active, proposed_at: new Date(0) }] : [];
  }
  if (sql.includes('diagnosis.model_versions')) {
    return [
      { ...at, id: ID(21), provider_key: 'provider', model_key: 'model', version_label: '1' },
    ];
  }
  if (sql.includes('diagnosis.prompt_versions')) {
    return [
      { ...at, id: ID(22), prompt_key: 'p', version_number: 1, content_checksum: 'a'.repeat(64) },
    ];
  }
  if (!sql.includes('unanswered')) return [];
  const none = { calls: '0', unpriced: '0', input_units: '0', output_units: '0', unanswered: '0' };
  const [from, to] = values as Date[];
  const period = `${String(from?.toISOString())} ${String(to?.toISOString())}`;
  const day = period === '2027-02-03T00:00:00.000Z 2027-02-04T00:00:00.000Z';
  if (!day) expect(period).toBe('2027-02-01T00:00:00.000Z 2027-03-01T00:00:00.000Z');
  const spent = String(day ? (over.today ?? 0) : over.spent);
  const reads = String(day ? (over.reads ?? 0) : 999);
  const money = { cost_micro_usd: spent, label_cost_micro_usd: spent };
  return [{ ...none, ...money, unanswered_cost_micro_usd: '0', label_reads: reads }];
}

function world(
  over: Partial<LabelReadingComposition> = {},
  options: Partial<DiagnosisApplicationOptions> = {},
  stored: Stored = { active: true, spent: 0 },
) {
  const written: (readonly unknown[])[] = [];
  const sink = createMemorySink();
  const metrics: unknown[] = [];
  const audits: AuditEventInput[] = [];
  const steps: string[] = [];
  const counted: unknown[] = [];
  let auditFails = false;
  const consent = createStaticMediaConsent();
  consent.grant(USER);
  const instrument = (definition: { readonly name: string }) => ({
    add: (value: number, labels: unknown) => metrics.push([definition.name, value, labels]),
    record: (_value: number, labels: unknown) => metrics.push([definition.name, labels]),
  });
  const reader = createScriptedLabelReader((_photo, _signal, used) => {
    steps.push('read');
    used({ inputUnits: 90, outputUnits: 12, costMicroUsd: 77 });
    return {
      make: { value: 'Acme', confidence: 'CLEAR' },
      model: null,
      serialNumber: { value: SERIAL, confidence: 'UNSURE' },
    };
  });
  const app = createDiagnosisApplication({
    database: {
      transaction: async (work: (tx: unknown) => Promise<unknown>) => {
        const query = (sql: string, values: readonly unknown[]) => {
          const table = /INSERT INTO diagnosis\.(\w+)/.exec(sql)?.[1];
          if (table !== undefined) {
            steps.push(table);
            written.push([table, ...values]);
          }
          const rows = rowsOf(sql, stored, values);
          return Promise.resolve({ rows, rowCount: table === undefined ? rows.length : 1 });
        };
        const result = await work({ query });
        steps.push('commit');
        return result;
      },
    } as unknown as Database,
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink,
    }),
    telemetry: {
      counter: instrument,
      histogram: instrument,
    } as unknown as NonNullable<DiagnosisApplicationOptions['telemetry']>,
    outbox: { append: () => Promise.reject(new Error('a label read appends no event')) },
    consent,
    environment: 'development',
    audit: (_tx: unknown, draft: AuditEventInput) => {
      if (auditFails) return Promise.reject(new Error('audit down'));
      audits.push(draft);
      return Promise.resolve('id');
    },
    clock: () => new Date('2027-02-03T04:05:06Z'),
    labelReading: {
      ...LIMITS,
      reader,
      dayAllowance: {
        take: (who) => {
          steps.push('counted');
          counted.push(who);
          return Promise.resolve('ALLOWED');
        },
      },
      ...over,
    },
    ...options,
  });
  const input = (more: Partial<ReadEquipmentLabelInput> = {}): ReadEquipmentLabelInput => ({
    actor: { type: 'user', userId: USER },
    purpose: 'HOMEOWNER_EQUIPMENT',
    subjectId: PROPERTY,
    relation: {
      mayRead: () => Promise.resolve(true),
      consentingUser: () => Promise.resolve(USER),
      property: () => Promise.resolve(PROPERTY),
    },
    ...more,
  });
  return {
    app,
    audits,
    consent,
    counted,
    input,
    metrics,
    reader,
    sink,
    steps,
    written,
    failAudit: () => {
      auditFails = true;
    },
  };
}
const code = (value: string) => expect.objectContaining({ code: value }) as unknown;

describe('readEquipmentLabel (FIX-DIAG-013 step 2)', () => {
  test('answers the proposal after the cost and one audit row, and no value is in a log, metric or audit row', async () => {
    const w = world();
    const answer = await w.app.queries.extractEquipmentIdentity({ ...w.input(), body: BODY });
    expect(answer).toEqual({
      outcome: 'READ',
      make: { value: 'Acme', confidence: 'CLEAR' },
      model: null,
      serial_number: { value: SERIAL, confidence: 'UNSURE' },
    });
    expect(w.steps).toEqual([
      'commit', // may a call be made?
      'counted', // the person's and the home's day
      'label_read_calls',
      'commit',
      'read',
      'ai_provider_calls',
      'commit',
    ]);
    expect(w.counted).toEqual([{ userId: USER, propertyId: PROPERTY }]);
    // the two cost rows: the same id, the versions, the money and the instant, and nothing else
    const [sent, answered] = w.written;
    const [, callId] = sent ?? [];
    expect(callId).toMatch(/^[0-9a-f-]{36}$/);
    const at = new Date('2027-02-03T04:05:06Z');
    expect(sent).toEqual(['label_read_calls', callId, ID(21), ID(22), ID(23), 500, at]);
    expect(answered).toEqual([
      'ai_provider_calls',
      callId,
      'LABEL_READING',
      ID(21),
      ID(22),
      ID(23),
      90,
      12,
      77,
      at,
    ]);
    expect(w.audits).toEqual([
      expect.objectContaining({
        action: 'equipment-label.read',
        resource: { type: 'property', id: PROPERTY },
        after: { purpose: 'HOMEOWNER_EQUIPMENT', outcome: 'READ' },
      }),
    ]);
    expect(w.metrics).toEqual([
      ['diagnosis.label_reads', 1, { purpose: 'HOMEOWNER_EQUIPMENT', outcome: 'READ' }],
      ['diagnosis.label_read_duration', { outcome: 'READ' }],
    ]);
    const recorded = JSON.stringify([w.audits, w.metrics, w.sink, w.written]);
    for (const secret of [SERIAL, 'Acme', PHOTO]) expect(recorded).not.toContain(secret);
  });

  test('a read that cannot be recorded gives no value', async () => {
    const w = world();
    w.failAudit();
    await expect(
      w.app.queries.extractEquipmentIdentity({ ...w.input(), body: BODY }),
    ).rejects.toThrow('audit down');
  });

  test('the caller is told just before the reader is called, and only then; if that throws, nothing is sent', async () => {
    const w = world();
    const read = (onReaderCall: () => void, body: unknown = BODY) =>
      w.app.queries.extractEquipmentIdentity({ ...w.input(), body, onReaderCall });
    await read(() => w.steps.push('told'));
    expect(w.steps.filter((step) => step !== 'commit')).toEqual([
      'counted',
      'label_read_calls',
      'told',
      'read',
      'ai_provider_calls',
    ]);
    const never = () => {
      throw new Error('told');
    };
    w.consent.withdraw(USER);
    await expect(read(never)).rejects.toEqual(code('DIAGNOSIS_MEDIA_CONSENT_REQUIRED'));
    w.consent.grant(USER);
    await expect(read(never)).rejects.toThrow('told');
    expect(w.reader.calls).toBe(1);
  });

  test('a failed read is recorded with its reason and says so', async () => {
    const reader = createScriptedLabelReader(() => {
      throw new Error(SERIAL);
    });
    const w = world({ reader });
    const failed = w.app.queries.extractEquipmentIdentity({ ...w.input(), body: BODY });
    await expect(failed).rejects.toMatchObject({
      code: 'DIAGNOSIS_LABEL_READ_FAILED',
      details: { reason: 'PROVIDER' },
    });
    expect(w.audits[0]?.after).toEqual({
      purpose: 'HOMEOWNER_EQUIPMENT',
      outcome: 'FAILED_PROVIDER',
    });
  });

  test.each([
    ['nothing', undefined],
    ['a cost that is no amount', { inputUnits: 1, outputUnits: 1, costMicroUsd: 0.5 }],
    ['no cost', { inputUnits: 1, outputUnits: 1 }],
  ])('a call that reports %s keeps only its ceiling', async (_name, usage) => {
    const reader = createScriptedLabelReader((_photo, _signal, used) => {
      if (usage !== undefined) used(usage as never);
      throw new Error('cut off');
    });
    const w = world({ reader });
    await expect(
      w.app.queries.extractEquipmentIdentity({ ...w.input(), body: BODY }),
    ).rejects.toEqual(code('DIAGNOSIS_LABEL_READ_FAILED'));
    expect(w.written.map(([table]) => table)).toEqual(['label_read_calls']);
  });

  test.each<
    [string, Partial<LabelReadingComposition>, { active: boolean; spent: number }, boolean]
  >([
    ['no active rollout', {}, { active: false, spent: 0 }, false],
    [
      'another provider',
      { runsAs: { ...LIMITS.runsAs, providerKey: 'x' } },
      { active: true, spent: 0 },
      false,
    ],
    [
      'another model',
      { runsAs: { ...LIMITS.runsAs, modelKey: 'x' } },
      { active: true, spent: 0 },
      false,
    ],
    [
      'another prompt',
      { runsAs: { ...LIMITS.runsAs, promptChecksum: 'b' } },
      { active: true, spent: 0 },
      false,
    ],
    ['room for exactly one more call', {}, { active: true, spent: 9500 }, true],
    ['not enough left for one call', {}, { active: true, spent: 9501 }, false],
  ])('%s', async (_name, over, stored, allowed) => {
    const w = world(over, {}, stored);
    const gate = w.app.queries.assertLabelMayBeRead(w.input());
    const read = w.app.queries.extractEquipmentIdentity({ ...w.input(), body: BODY });
    if (allowed) {
      await expect(gate).resolves.toBeUndefined();
      await expect(read).resolves.toMatchObject({ outcome: 'READ' });
      return;
    }
    await expect(gate).rejects.toEqual(code('DIAGNOSIS_LABEL_READING_NOT_AVAILABLE'));
    await expect(read).rejects.toEqual(code('DIAGNOSIS_LABEL_READING_NOT_AVAILABLE'));
    expect([w.reader.calls, w.written]).toEqual([0, []]);
  });

  test.each<[string, Omit<Stored, 'active' | 'spent'>, boolean]>([
    ["the day's last read", { reads: 4 }, true],
    ["no read left in the environment's day", { reads: 5 }, false],
    ["exactly one more call left in the day's money", { today: 4500 }, true],
    ["not enough of the day's money for one call", { today: 4501 }, false],
  ])('%s', async (_name, day, allowed) => {
    const w = world({}, {}, { active: true, spent: 0, ...day });
    const gate = w.app.queries.assertLabelMayBeRead(w.input());
    const read = w.app.queries.extractEquipmentIdentity({ ...w.input(), body: BODY });
    if (allowed) {
      await expect(gate).resolves.toBeUndefined();
      await expect(read).resolves.toMatchObject({ outcome: 'READ' });
      return;
    }
    const full = { code: 'DIAGNOSIS_LABEL_DAY_LIMIT_REACHED', status: 429, retryable: false };
    await expect(gate).rejects.toMatchObject(full);
    await expect(read).rejects.toMatchObject(full);
    // the person and the home lose none of their own reads to it, and nothing is recorded or sent
    expect([w.counted, w.reader.calls, w.written, w.audits]).toEqual([[], 0, [], []]);
  });

  test.each([
    ["the person's day full", 'LIMIT_PERSON', 'DIAGNOSIS_LABEL_DAY_LIMIT_REACHED'],
    ["the home's day full", 'LIMIT_HOME', 'DIAGNOSIS_LABEL_DAY_LIMIT_REACHED'],
    ['a count that cannot be had', undefined, 'DIAGNOSIS_LABEL_CHECK_UNAVAILABLE'],
  ] as const)(
    '%s: refused, nothing recorded or sent, and typing named',
    async (_name, full, refusal) => {
      const take = () =>
        full === undefined ? Promise.reject(new Error('redis down')) : Promise.resolve(full);
      const w = world({ dayAllowance: { take } });
      const read = w.app.queries.extractEquipmentIdentity({ ...w.input(), body: BODY });
      await expect(read).rejects.toMatchObject({
        code: refusal,
        message: expect.stringContaining('Type the details') as unknown,
      });
      expect([w.reader.calls, w.written, w.audits]).toEqual([0, [], []]);
    },
  );

  test('a home that is not known is not counted, and refuses', async () => {
    const w = world();
    const relation = { ...w.input().relation, property: () => Promise.resolve(undefined) };
    await expect(
      w.app.queries.extractEquipmentIdentity({ ...w.input({ relation }), body: BODY }),
    ).rejects.toEqual(code('DIAGNOSIS_LABEL_CHECK_UNAVAILABLE'));
    expect([w.counted, w.reader.calls, w.written]).toEqual([[], 0, []]);
  });

  test('a photo that is refused costs nobody a read of the day', async () => {
    const w = world();
    const body = { ...BODY, photo_base64: Buffer.from('%PDF-1.7').toString('base64') };
    await expect(w.app.queries.extractEquipmentIdentity({ ...w.input(), body })).rejects.toEqual(
      code('DIAGNOSIS_LABEL_PHOTO_REFUSED'),
    );
    expect(w.counted).toEqual([]);
  });

  test.each([undefined, {}, { take: 5 }])('a reader without the counts of a day: %j', (none) => {
    expect(() => world({ dayAllowance: none as never })).toThrow();
  });

  test.each([
    'maxPhotoBytes',
    'maxPhotoPixels',
    'maxPhotoSidePixels',
    'timeoutMs',
    'maxReadsAtOnce',
    'callCostCeilingMicroUsd',
    'monthlySpendLimitMicroUsd',
    'dailySpendLimitMicroUsd',
    'dailyReadLimit',
  ] as const)('a reader without %s cannot be composed', (limit) => {
    for (const value of [undefined, 0, -1, 1.5, Number.NaN]) {
      expect(() => world({ [limit]: value })).toThrow(/every limit/);
    }
  });

  test('a reader cannot be composed without what it runs as, nor without an environment', () => {
    expect(() => world({ runsAs: undefined as never })).toThrow(/what it runs as/);
    expect(() => world({}, { environment: undefined as never })).toThrow(/named environment/);
  });

  test('the refusals of the gate, each before a photo exists', async () => {
    const w = world();
    const gate = (more: Partial<ReadEquipmentLabelInput>) =>
      w.app.queries.assertLabelMayBeRead(w.input(more));
    await expect(gate({})).resolves.toBeUndefined();
    const relation = w.input().relation;
    await expect(
      gate({ relation: { ...relation, mayRead: () => Promise.resolve(false) } }),
    ).rejects.toEqual(code('AUTH_FORBIDDEN'));
    await expect(
      gate({ relation: { ...relation, mayRead: () => Promise.reject(new Error('down')) } }),
    ).rejects.toEqual(code('DIAGNOSIS_LABEL_CHECK_UNAVAILABLE'));
    await expect(
      gate({ relation: { ...relation, consentingUser: () => Promise.resolve(undefined) } }),
    ).rejects.toEqual(code('DIAGNOSIS_MEDIA_CONSENT_REQUIRED'));
    await expect(gate({ purpose: 'WORK_ORDER_EQUIPMENT' })).rejects.toEqual(
      code('DIAGNOSIS_LABEL_PURPOSE_NOT_PERMITTED'),
    );
    expect(w.reader.calls).toBe(0);
    expect(w.audits).toEqual([]);
  });

  test.each([
    ['no body', undefined],
    ['the other purpose', { ...BODY, purpose: 'WORK_ORDER_EQUIPMENT' }],
    ['a purpose outside the list', { ...BODY, purpose: 'MARKETING' }],
    ['an unknown field', { ...BODY, note: 'x' }],
    ['no photo', { purpose: BODY.purpose }],
    ['text that is not base64', { ...BODY, photo_base64: `${PHOTO}!` }],
    ['base64 of another alphabet', { ...BODY, photo_base64: '_9j-' }],
  ])('%s is refused before the reader', async (_name, body) => {
    const w = world();
    await expect(w.app.queries.extractEquipmentIdentity({ ...w.input(), body })).rejects.toEqual(
      code('DIAGNOSIS_REQUEST_INVALID'),
    );
    expect(w.reader.calls).toBe(0);
  });

  test('a photo that cannot be cleaned is refused, unread and unrecorded', async () => {
    const w = world();
    const body = { ...BODY, photo_base64: Buffer.from('%PDF-1.7').toString('base64') };
    await expect(
      w.app.queries.extractEquipmentIdentity({ ...w.input(), body }),
    ).rejects.toMatchObject({
      code: 'DIAGNOSIS_LABEL_PHOTO_REFUSED',
      details: { reason: 'NOT_A_PHOTO' },
    });
    expect(w.reader.calls).toBe(0);
    expect(w.audits).toEqual([]);
  });

  test('synthetic work order reads cannot be composed outside development, nor for release', () => {
    const synthetic = { syntheticWorkOrderReads: true };
    expect(() => world(synthetic)).not.toThrow();
    for (const environment of ['staging', 'production'] as const) {
      expect(() => world(synthetic, { environment })).toThrow(/synthetic test data only/);
    }
  });

  test('with no reader composed the application says so, and tells the routes there is none', async () => {
    const w = world({}, { labelReading: undefined as never });
    expect(w.app.labelReading).toBeUndefined();
    await expect(w.app.queries.assertLabelMayBeRead(w.input())).rejects.toEqual(
      code('DIAGNOSIS_LABEL_READING_NOT_AVAILABLE'),
    );
  });
});
