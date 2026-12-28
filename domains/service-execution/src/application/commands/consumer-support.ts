import type { EventEnvelope } from '@fixora/event-types';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/checks.js';
import type { ServiceRuntime } from './runtime.js';

/** What the Service Execution consumers share: the ids of an event, and their log line. */
export const eventIdOf = (name: string, event: EventEnvelope): string => {
  const id = typeof event.event_id === 'string' ? event.event_id.toLowerCase() : '';
  if (!isUuid(id)) throw new TypeError(`${name}: the event id is not a uuid`);
  return id;
};

export const uuidField = (name: string, event: EventEnvelope, field: string): string => {
  if (!isRecord(event.payload)) throw new TypeError(`${name}: the payload is not an object`);
  const value = event.payload[field];
  const id = typeof value === 'string' ? value.toLowerCase() : value;
  if (!isUuid(id)) throw new TypeError(`${name}: ${field} is not a uuid`);
  return id;
};

export function logged(
  runtime: ServiceRuntime,
  consumer: string,
  outcome: string,
  fields: Readonly<Record<string, string>>,
): void {
  try {
    runtime.logger.info('service consumer', { consumer, outcome, ...fields });
  } catch {
    // telemetry never fails the work
  }
}
