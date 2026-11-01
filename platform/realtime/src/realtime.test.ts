import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import {
  SSE_HEARTBEAT,
  createLocalStatusNotifier,
  formatChangedEvent,
  formatSyncEvent,
  readStatusNotice,
  readStreamResource,
} from './index.js';

const WORK_ORDER = { type: 'work_order', id: 'wo-1' };

describe('the entry point', () => {
  test('exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual(
      [
        'MAX_STREAM_RESOURCE_ID_LENGTH',
        'MAX_STREAM_RESOURCE_TYPE_LENGTH',
        'SSE_CONTENT_TYPE',
        'SSE_HEARTBEAT',
        'STREAM_EVENTS',
        'createLocalStatusNotifier',
        'formatChangedEvent',
        'formatSyncEvent',
        'readStatusNotice',
        'readStreamResource',
      ].sort(),
    );
    expect(entry.STREAM_EVENTS).toEqual({ sync: 'sync', changed: 'changed' });
    expect(entry.SSE_CONTENT_TYPE).toBe('text/event-stream; charset=utf-8');
  });
});

describe('notices', () => {
  test('a resource and an optional version, frozen; nothing else is kept', () => {
    expect(readStreamResource(WORK_ORDER)).toEqual(WORK_ORDER);
    expect(readStatusNotice({ resource: WORK_ORDER, version: 3, state: 'closed' })).toEqual({
      resource: WORK_ORDER,
      version: 3,
    });
    expect(Object.isFrozen(readStatusNotice({ resource: WORK_ORDER }))).toBe(true);
  });

  test('anything outside the bounds is refused', () => {
    for (const bad of [
      null,
      { type: 'WorkOrder', id: '1' },
      { type: 'work_order', id: ' ' },
      { type: 'work_order', id: 'a\nb' },
      { type: 'x'.repeat(65), id: '1' },
      { type: 'work_order', id: 'x'.repeat(257) },
    ])
      expect(readStreamResource(bad), JSON.stringify(bad)).toBeUndefined();
    for (const version of [0, -1, 1.5, '2'])
      expect(readStatusNotice({ resource: WORK_ORDER, version }), String(version)).toBeUndefined();
  });
});

describe('the wire format (AC-01)', () => {
  test('sync and changed carry only the resource and the version, one data line each', () => {
    expect(formatSyncEvent(WORK_ORDER)).toBe(
      'event: sync\ndata: {"resource":{"type":"work_order","id":"wo-1"}}\n\n',
    );
    expect(formatChangedEvent({ resource: WORK_ORDER, version: 8 })).toBe(
      'event: changed\ndata: {"resource":{"type":"work_order","id":"wo-1"},"version":8}\n\n',
    );
    expect(formatChangedEvent({ resource: WORK_ORDER })).toBe(
      'event: changed\ndata: {"resource":{"type":"work_order","id":"wo-1"}}\n\n',
    );
    expect(SSE_HEARTBEAT.startsWith(':')).toBe(true);
  });

  test('a line break in an id cannot end the event or inject a field', () => {
    const event = formatChangedEvent({ resource: { type: 'work_order', id: 'x\n\nevent: sync' } });
    expect(event.split('\n\n')).toHaveLength(2);
    expect(event.match(/^event:/gm)).toHaveLength(1);
  });
});

describe('the local notifier (D7)', () => {
  test('a notice reaches the subscribers of its resource only, until they unsubscribe', () => {
    const notifier = createLocalStatusNotifier();
    const seen: unknown[] = [];
    const other: unknown[] = [];
    const stop = notifier.subscribe(WORK_ORDER, (n) => seen.push(n));
    notifier.subscribe({ type: 'work_order', id: 'wo-2' }, (n) => other.push(n));
    expect(notifier.subscribers()).toBe(2);
    notifier.publish({ resource: WORK_ORDER, version: 2 });
    expect(seen).toEqual([{ resource: WORK_ORDER, version: 2 }]);
    expect(other).toEqual([]);
    stop();
    stop(); // idempotent
    notifier.publish({ resource: WORK_ORDER, version: 3 });
    expect(seen).toHaveLength(1);
    expect(notifier.subscribers()).toBe(1);
  });

  test('a listener that throws does not stop the others; bad input is a TypeError', () => {
    const notifier = createLocalStatusNotifier();
    const seen: unknown[] = [];
    notifier.subscribe(WORK_ORDER, () => {
      throw new Error('broken stream');
    });
    notifier.subscribe(WORK_ORDER, (n) => seen.push(n));
    notifier.publish({ resource: WORK_ORDER });
    expect(seen).toHaveLength(1);
    expect(() => {
      notifier.publish({ resource: { type: 'Bad', id: '1' } });
    }).toThrow(TypeError);
    expect(() => notifier.subscribe(WORK_ORDER, 'x' as never)).toThrow(TypeError);
  });
});
