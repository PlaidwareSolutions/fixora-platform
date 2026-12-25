import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { CONSUMER_NAME_PATTERN, MAX_CONSUMER_NAME_LENGTH } from '@fixora/platform-idempotency';
import { describe, expect, test } from 'vitest';

import type { TimelineEntryInput, TimelineRepository } from '../../domain/aggregates/model.js';
import { SUBJECT_TYPES } from '../../domain/value-objects/catalogue.js';
import {
  createTimelineConsumers,
  timelineConsumerName,
  timelineEntriesOf,
} from './timeline-projection.js';
import { SUBJECT_FIELDS, TIMELINE_SOURCES, type TimelineSource } from './timeline-sources.js';

/**
 * FIX-OPS-004 Part A2, plan D-14 to D-16: the timeline's sources are exactly the registered events of
 * other domains that name a case subject, and each consumer writes one entry per subject it names.
 */
const ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const read = (path: string): string => readFileSync(`${ROOT}${path}`, 'utf8');

interface RegistryEntry {
  readonly constant: string;
  readonly event_type: string;
  readonly owner: string;
  readonly version: number;
  readonly status: string;
  readonly payload_schema: string;
}

const registry = (JSON.parse(read('contracts/events/registry.json')) as { events: RegistryEntry[] })
  .events;

/** The sources computed from the registry: what the table must equal. */
function computed(): {
  eventType: string;
  producer: string;
  versions: number[];
  fields: string[];
}[] {
  const byType = new Map<string, { producer: string; versions: number[]; fields: Set<string> }>();
  for (const e of registry) {
    if (e.status !== 'registered' || e.owner === 'operations') continue;
    const schema = JSON.parse(read(`contracts/events/${e.payload_schema}`)) as {
      properties?: Record<string, unknown>;
    };
    const named = Object.keys(SUBJECT_FIELDS).filter((f) => f in (schema.properties ?? {}));
    if (named.length === 0) continue;
    const entry = byType.get(e.event_type) ?? {
      producer: e.owner,
      versions: [],
      fields: new Set<string>(),
    };
    entry.versions.push(e.version);
    for (const f of named) entry.fields.add(f);
    byType.set(e.event_type, entry);
  }
  return [...byType.entries()].map(([eventType, e]) => ({
    eventType,
    producer: e.producer,
    versions: e.versions.sort((a, b) => a - b),
    fields: Object.keys(SUBJECT_FIELDS).filter((f) => e.fields.has(f)),
  }));
}

const W = '0c1d2e3f-4a5b-4c6d-8e7f-000000400101';
const R = '5e7d1c2b-3a4f-4b6c-9d8e-000000400201';
const T = '7a1b2c3d-4e5f-4a6b-8c7d-000000400301';
const EVENT = '9f8e7d6c-5b4a-4c3d-8e2f-000000400401';

const sourceOf = (eventType: string): TimelineSource => {
  const found = TIMELINE_SOURCES.find((s) => s.eventType === eventType);
  if (found === undefined) throw new Error(eventType);
  return found;
};
const envelope = (eventType: string, payload: unknown, version = 1): EventEnvelope =>
  ({
    event_id: EVENT,
    event_type: eventType,
    event_version: version,
    occurred_at: '2026-12-01T10:00:00.000Z',
    payload,
  }) as unknown as EventEnvelope;

/** `platform/observability` `LABEL_VALUE`: a metric label value is at most 64 characters. */
const METRIC_LABEL_VALUE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

describe('FIX-OPS-004 D-14: the sources', () => {
  test('equal the registered events of other domains that name a case subject', () => {
    expect(
      TIMELINE_SOURCES.map((s) => ({
        eventType: s.eventType,
        producer: s.producer,
        versions: [...s.versions],
        fields: [...s.fields],
      })).sort((a, b) => a.eventType.localeCompare(b.eventType)),
    ).toEqual(computed().sort((a, b) => a.eventType.localeCompare(b.eventType)));
  });

  test('every subject field names a case subject type, and every subject type but the campaign run has a field', () => {
    // FIX-GROW-006 D-5: a campaign run has no timeline source. Growth's other events that name a run
    // are one per recipient; the case shows its own history and the staff member reads the run in
    // Management.
    expect([...Object.values(SUBJECT_FIELDS)].sort()).toEqual(
      SUBJECT_TYPES.filter((t) => t !== 'CAMPAIGN_RUN').sort(),
    );
  });

  test('no Operations event is a source: the case shows its own history', () => {
    for (const s of TIMELINE_SOURCES) expect(s.producer).not.toBe('operations');
  });

  test('one consumer per event type, each a valid and unique consumer name', () => {
    const names = TIMELINE_SOURCES.map((s) => timelineConsumerName(s.eventType));
    expect(new Set(names).size).toBe(TIMELINE_SOURCES.length);
    for (const name of names) {
      expect(name).toMatch(CONSUMER_NAME_PATTERN);
      expect(name.length).toBeLessThanOrEqual(MAX_CONSUMER_NAME_LENGTH);
      // the worker labels its consumer metrics with the name (`platform-observability` label grammar)
      expect(name).toMatch(METRIC_LABEL_VALUE);
    }
    expect(timelineConsumerName('fixora.marketplace_fulfillment.job_offered')).toBe(
      'ops-timeline.marketplace_fulfillment.job_offered',
    );
  });

  test('the manifest lists every source event as consumed (D-18)', () => {
    const manifest = read('domains/operations/manifest.yaml');
    for (const s of TIMELINE_SOURCES) {
      const constant = registry.find((e) => e.event_type === s.eventType)?.constant ?? '';
      expect(manifest, constant).toMatch(new RegExp(`^  - ${constant}$`, 'm'));
    }
  });
});

describe('FIX-OPS-004 D-15: the entries of one event', () => {
  test('one entry per subject named, with the event id, type, version, producer and time', () => {
    const source = sourceOf('fixora.service_execution.work_started');
    const entries = timelineEntriesOf(
      source,
      envelope(source.eventType, {
        service_request_id: R,
        work_order_id: W.toUpperCase(),
        technician_id: T,
      }),
    );
    expect(entries.map((e) => [e.subjectType, e.subjectId])).toEqual([
      ['SERVICE_REQUEST', R],
      ['WORK_ORDER', W],
      ['TECHNICIAN', T],
    ]);
    for (const e of entries) {
      expect(e).toEqual({
        eventId: EVENT,
        eventType: 'fixora.service_execution.work_started',
        eventVersion: 1,
        producer: 'service-execution',
        subjectType: e.subjectType,
        subjectId: e.subjectId,
        occurredAt: new Date('2026-12-01T10:00:00.000Z'),
      });
    }
  });

  test('G-COM-004-1 step 1: a cancelled work order is on the request and the work order; its cause and state are not read', () => {
    const source = sourceOf('fixora.service_execution.work_order_cancelled');
    const entries = timelineEntriesOf(
      source,
      envelope(source.eventType, {
        work_order_id: W,
        service_request_id: R,
        state: 'CANCELLED',
        cause: 'ASSIGNMENT_ENDED',
        cancelled_at: '2026-12-01T10:00:00.000Z',
      }),
    );
    const common = {
      eventId: EVENT,
      eventType: source.eventType,
      eventVersion: 1,
      producer: 'service-execution',
      occurredAt: new Date('2026-12-01T10:00:00.000Z'),
    };
    expect(entries).toEqual([
      { ...common, subjectType: 'SERVICE_REQUEST', subjectId: R },
      { ...common, subjectType: 'WORK_ORDER', subjectId: W },
    ]);
  });

  test('Part B (D-24): a payout fact is on the payout and its payment; no amount is read', () => {
    const source = sourceOf('fixora.commerce.payout_failed');
    const entries = timelineEntriesOf(
      source,
      envelope(source.eventType, {
        payout_id: W,
        payment_id: R,
        payee_organization_id: T,
        amount: { amount_minor: 12_345, currency: 'USD' },
        payout_state: 'FAILED',
      }),
    );
    expect(entries.map((e) => [e.subjectType, e.subjectId])).toEqual([
      ['PAYMENT', R],
      ['PAYOUT', W],
    ]);
    expect(JSON.stringify(entries)).not.toContain('12345');
    expect(JSON.stringify(entries)).not.toContain(T);
  });

  test('G-COM-004-9: version 2 of a reconciliation exception is on its payment, or nowhere without one', () => {
    const source = sourceOf('fixora.commerce.reconciliation_exception_created');
    const payload = (payment: string | null, kind: string) => ({
      reconciliation_item_id: W,
      payment_id: payment,
      kind,
      difference: { amount_minor: 12_345, currency: 'USD' },
    });
    const named = timelineEntriesOf(
      source,
      envelope(source.eventType, payload(R, 'PROVIDER_OUTCOME_UNKNOWN'), 2),
    );
    expect(named.map((e) => [e.eventVersion, e.subjectType, e.subjectId])).toEqual([
      [2, 'PAYMENT', R],
    ]);
    // the item is no case subject, and neither its kind nor its amount is read
    expect(JSON.stringify(named)).not.toMatch(new RegExp(`${W}|12345|PROVIDER_OUTCOME_UNKNOWN`));
    expect(
      timelineEntriesOf(source, envelope(source.eventType, payload(null, 'UNMATCHED_REFUND'), 2)),
    ).toEqual([]);
  });

  test('a null or absent subject field adds nothing; no other field is read', () => {
    const source = sourceOf('fixora.marketplace_supply.credential_rejected');
    const entries = timelineEntriesOf(
      source,
      envelope(source.eventType, { technician_id: null, contractor_id: R, note: 'free text' }),
    );
    expect(entries.map((e) => e.subjectType)).toEqual(['CONTRACTOR']);
    expect(JSON.stringify(entries)).not.toContain('free text');
    expect(timelineEntriesOf(source, envelope(source.eventType, {}))).toEqual([]);
  });

  test('a subject field that is not a uuid, or a malformed envelope, fails the delivery', () => {
    const source = sourceOf('fixora.marketplace_fulfillment.matching_started');
    expect(() =>
      timelineEntriesOf(source, envelope(source.eventType, { service_request_id: 'x' })),
    ).toThrow(TypeError);
    expect(() => timelineEntriesOf(source, envelope(source.eventType, null))).toThrow(TypeError);
    expect(() =>
      timelineEntriesOf(source, {
        ...envelope(source.eventType, { service_request_id: R }),
        occurred_at: 'not a time',
      }),
    ).toThrow(TypeError);
  });
});

describe('FIX-OPS-004 D-16: the consumers', () => {
  const written: TimelineEntryInput[][] = [];
  const timeline: TimelineRepository = {
    recordEntries: (_tx, entries) => {
      written.push([...entries]);
      return Promise.resolve(entries.length);
    },
    listForSubject: () => Promise.reject(new Error('not read by a consumer')),
  };
  const consumers = createTimelineConsumers({ timeline });
  const tx = {} as Transaction;

  test('one per source, for its event type and every registered version', () => {
    expect(consumers.map((c) => [c.name, c.eventType, [...c.versions]])).toEqual(
      TIMELINE_SOURCES.map((s) => [
        timelineConsumerName(s.eventType),
        s.eventType,
        [...s.versions],
      ]),
    );
  });

  test('an event naming a subject is applied; one naming none is skipped and writes nothing', async () => {
    const consumer = consumers.find(
      (c) => c.eventType === 'fixora.marketplace_supply.credential_expired',
    );
    if (consumer === undefined) throw new Error('consumer');
    written.length = 0;
    await expect(
      consumer.handle(tx, envelope(consumer.eventType, { technician_id: T, contractor_id: R })),
    ).resolves.toBe('applied');
    expect(written).toHaveLength(1);
    await expect(
      consumer.handle(tx, envelope(consumer.eventType, { technician_id: null })),
    ).resolves.toBe('skipped');
    expect(written).toHaveLength(1);
  });
});
