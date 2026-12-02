import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import {
  type ConsumerEffect,
  type EventConsumer,
  defineEventConsumer,
} from '@fixora/platform-idempotency';

import type { TimelineEntryInput, TimelineRepository } from '../../domain/aggregates/model.js';
import { isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { SUBJECT_FIELDS, TIMELINE_SOURCES, type TimelineSource } from './timeline-sources.js';

/**
 * `TimelineProjection` (FIX-OPS-004 Part A2, plan D-14 to D-16; OD-W8-18 C): one consumer per source
 * event type of `timeline-sources.ts`. Each writes one entry per case subject the event names (the
 * event id, type, version, producing domain and `occurred_at`, and the subject by reference), in the
 * transaction the worker's router opens under `consumeOnce`. A null or absent subject field adds
 * nothing; a present field that is not a uuid is a malformed event and fails the delivery. The
 * projection acts for nobody: no system actor, no audit row, no command (invariant 4).
 */

/**
 * The consumer name of a source: `ops-timeline.<domain>.<event>`, from the event type. The domain
 * keeps names of different domains apart; the short prefix keeps every name inside the worker's
 * metric label grammar (64 characters), which a longer name breaks at the first duplicate or
 * failure (the consumer's metrics refuse the label).
 */
export function timelineConsumerName(eventType: string): string {
  const [, domain, event] = eventType.split('.');
  return `ops-timeline.${domain ?? ''}.${event ?? ''}`;
}

/** The entries one event adds (pure; exported for the unit tests). */
export function timelineEntriesOf(
  source: TimelineSource,
  event: EventEnvelope,
): readonly TimelineEntryInput[] {
  const consumer = timelineConsumerName(source.eventType);
  const payload: unknown = event.payload;
  if (!isRecord(payload)) throw new TypeError(`${consumer}: payload is not an object`);
  const eventId = typeof event.event_id === 'string' ? event.event_id.toLowerCase() : undefined;
  if (!isUuid(eventId)) throw new TypeError(`${consumer}: event_id is not a uuid`);
  const occurredAt = new Date(event.occurred_at);
  if (!isDate(occurredAt)) throw new TypeError(`${consumer}: occurred_at is not a time`);
  const entries: TimelineEntryInput[] = [];
  for (const field of source.fields) {
    const raw = payload[field];
    if (raw === null || raw === undefined) continue;
    const subjectId = typeof raw === 'string' ? raw.toLowerCase() : raw;
    if (!isUuid(subjectId)) throw new TypeError(`${consumer}: ${field} is not a uuid`);
    entries.push(
      Object.freeze({
        eventId,
        eventType: source.eventType,
        eventVersion: event.event_version,
        producer: source.producer,
        subjectType: SUBJECT_FIELDS[field],
        subjectId,
        occurredAt,
      }),
    );
  }
  return Object.freeze(entries);
}

export interface TimelineProjectionDeps {
  readonly timeline: TimelineRepository;
}

/** The timeline consumers, one per source (composed by `fixora-worker`). */
export function createTimelineConsumers(deps: TimelineProjectionDeps): readonly EventConsumer[] {
  return Object.freeze(
    TIMELINE_SOURCES.map((source) =>
      defineEventConsumer({
        name: timelineConsumerName(source.eventType),
        eventType: source.eventType,
        versions: [...source.versions],
        handle: async (tx: Transaction, event: EventEnvelope): Promise<ConsumerEffect> => {
          const entries = timelineEntriesOf(source, event);
          if (entries.length === 0) return 'skipped';
          await deps.timeline.recordEntries(tx, entries);
          return 'applied';
        },
      }),
    ),
  );
}
