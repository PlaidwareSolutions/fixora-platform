import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { findRepositoryRoot } from '@fixora/platform-events';
import { describe, expect, test } from 'vitest';

import { DATA_CLASSIFICATIONS, RETENTION_CLASSES } from './registry.js';

/**
 * FIX-HOME-004 decision D9 (Canonical Event Catalog section 24; FD-14 statement 8): every
 * registered event of `contracts/events/registry.json` names, as its `retention_class`, a class of
 * this retention registry, and as its `pii_classification` a Data Architecture section 9 level. The
 * event registry says which window a stored event falls under; this registry owns the window. A
 * class renamed or removed here, or an event registered against an unknown class, fails here, so
 * the two registries cannot drift.
 */

interface RegisteredEvent {
  readonly constant: string;
  readonly status: string;
  readonly pii_classification?: string;
  readonly retention_class?: string;
}

const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('the repository root was not found');
const registry = JSON.parse(readFileSync(join(root, 'contracts/events/registry.json'), 'utf8')) as {
  events: RegisteredEvent[];
};
const registered = registry.events.filter((event) => event.status === 'registered');
const classIds = new Set(RETENTION_CLASSES.map((entry) => entry.id));

describe('the event registry metadata against the retention registry (FIX-HOME-004 D9)', () => {
  test('at least one event is registered, and each names a retention class of this registry', () => {
    expect(registered.length).toBeGreaterThanOrEqual(1);
    for (const event of registered) {
      expect(classIds.has(event.retention_class ?? ''), event.constant).toBe(true);
    }
  });

  test('every registered event is stored in the outbox, so its class is delivered-outbox-event', () => {
    // the outbox row is an event's only stored copy (platform.job_failures holds no payload), and no
    // registrar has yet stored an event anywhere else; a requirement that does registers its class
    // here first and changes this expectation
    expect(new Set(registered.map((event) => event.retention_class))).toEqual(
      new Set(['delivered-outbox-event']),
    );
  });

  test('every pii_classification is a Data Architecture section 9 level', () => {
    for (const event of registered) {
      expect(DATA_CLASSIFICATIONS, event.constant).toContain(event.pii_classification);
    }
  });
});
