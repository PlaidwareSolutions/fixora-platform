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

function world(
  over: Partial<LabelReadingComposition> = {},
  options: Partial<DiagnosisApplicationOptions> = {},
) {
  const sink = createMemorySink();
  const metrics: unknown[] = [];
  const audits: AuditEventInput[] = [];
  const steps: string[] = [];
  let auditFails = false;
  const consent = createStaticMediaConsent();
  consent.grant(USER);
  const instrument = (definition: { readonly name: string }) => ({
    add: (value: number, labels: unknown) => metrics.push([definition.name, value, labels]),
    record: (_value: number, labels: unknown) => metrics.push([definition.name, labels]),
  });
  const reader = createScriptedLabelReader(() => {
    steps.push('read');
    return {
      make: { value: 'Acme', confidence: 'CLEAR' },
      model: null,
      serialNumber: { value: SERIAL, confidence: 'UNSURE' },
    };
  });
  const app = createDiagnosisApplication({
    database: {
      transaction: async (work: (tx: unknown) => Promise<unknown>) => {
        const result = await work({});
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
    labelReading: { reader, maxPhotoBytes: 1000, maxPhotoPixels: 1000, timeoutMs: 1000, ...over },
    ...options,
  });
  const input = (more: Partial<ReadEquipmentLabelInput> = {}): ReadEquipmentLabelInput => ({
    actor: { type: 'user', userId: USER },
    purpose: 'HOMEOWNER_EQUIPMENT',
    subjectId: PROPERTY,
    relation: {
      mayRead: () => Promise.resolve(true),
      consentingUser: () => Promise.resolve(USER),
    },
    ...more,
  });
  return {
    app,
    audits,
    consent,
    input,
    metrics,
    reader,
    sink,
    steps,
    failAudit: () => {
      auditFails = true;
    },
  };
}
const code = (value: string) => expect.objectContaining({ code: value }) as unknown;

describe('readEquipmentLabel (FIX-DIAG-013 step 2)', () => {
  test('answers the proposal after one audit row, and no value is in a log, metric or audit row', async () => {
    const w = world();
    const answer = await w.app.queries.extractEquipmentIdentity({ ...w.input(), body: BODY });
    expect(answer).toEqual({
      outcome: 'READ',
      make: { value: 'Acme', confidence: 'CLEAR' },
      model: null,
      serial_number: { value: SERIAL, confidence: 'UNSURE' },
    });
    expect(w.steps).toEqual(['read', 'commit']);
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
    const recorded = JSON.stringify([w.audits, w.metrics, w.sink]);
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
    expect(w.steps).toEqual(['told', 'read', 'commit']);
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
    expect(() => world(synthetic, { environment: undefined as never })).toThrow(
      /synthetic test data only/,
    );
  });

  test('with no reader composed the application says so, and tells the routes there is none', async () => {
    const w = world({}, { labelReading: undefined as never });
    expect(w.app.labelReading).toBeUndefined();
    await expect(w.app.queries.assertLabelMayBeRead(w.input())).rejects.toEqual(
      code('DIAGNOSIS_LABEL_READING_NOT_AVAILABLE'),
    );
  });
});
