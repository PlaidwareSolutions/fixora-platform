import type { StatusStream, StatusStreamEnd, StatusStreamEvent } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { type LiveState, MIN_STREAM_LIFE_MS, createLiveConnection } from './use-live-refresh';

/**
 * The rules of FIX-OPSW-014 D-6 and D-7 with scripted streams: every `sync` and `changed` is one
 * read; a stream the server ended is opened again at once; a failed, refused or short-lived one is
 * not opened again by itself; 404 and 403 end live refresh for the screen.
 */
interface Scripted {
  emit(kind: StatusStreamEvent['kind']): void;
  finish(end: StatusStreamEnd): Promise<void>;
  closed: boolean;
}

function harness() {
  const streams: Scripted[] = [];
  const states: LiveState[] = [];
  const reports: string[] = [];
  const clock = { now: 1_000_000 };
  let reads = 0;
  const read = { busy: false };
  const connection = createLiveConnection({
    busy: () => read.busy,
    open: (onEvent) => {
      let resolve: (end: StatusStreamEnd) => void = () => undefined;
      const done = new Promise<StatusStreamEnd>((r) => {
        resolve = r;
      });
      const scripted: Scripted = {
        closed: false,
        emit: (kind) => {
          onEvent({ kind });
        },
        finish: async (end) => {
          resolve(end);
          await done;
          await Promise.resolve();
        },
      };
      streams.push(scripted);
      const stream: StatusStream = {
        done,
        close: () => {
          scripted.closed = true;
          resolve({ kind: 'closed' });
        },
      };
      return stream;
    },
    refresh: () => {
      reads += 1;
      read.busy = true;
    },
    onState: (state) => states.push(state),
    report: (name) => reports.push(name),
    now: () => clock.now,
  });
  const last = (): Scripted => {
    const stream = streams.at(-1);
    if (stream === undefined) throw new Error('no stream was opened');
    return stream;
  };
  /** The screen's read answered, as `useRead` reports it. */
  const answer = (): void => {
    read.busy = false;
    connection.settled();
  };
  return { connection, streams, states, reports, clock, read, answer, reads: () => reads, last };
}

describe('createLiveConnection (FIX-OPSW-014 D-6, D-7)', () => {
  it('every sync and every changed is one read, and nothing else is', async () => {
    const h = harness();
    h.connection.start();
    expect(h.streams).toHaveLength(1);
    expect(h.states).toEqual([]);
    expect(h.reads()).toBe(0);
    h.last().emit('sync');
    expect(h.states).toEqual(['on']);
    expect(h.reports).toEqual(['live_refresh_connected']);
    expect(h.reads()).toBe(1);
    h.answer();
    h.last().emit('changed');
    h.answer();
    h.last().emit('changed');
    h.answer();
    expect(h.reads()).toBe(3);
    // a second start while a stream is open opens nothing
    h.connection.start();
    expect(h.streams).toHaveLength(1);
    await Promise.resolve();
    expect(h.states).toEqual(['on']);
  });

  it('a burst of notices never discards a read in flight: one read is owed, and made when it answers', async () => {
    const h = harness();
    h.connection.start();
    h.last().emit('sync');
    expect(h.reads()).toBe(1);
    for (let n = 0; n < 50; n += 1) h.last().emit('changed');
    expect(h.reads()).toBe(1);
    h.answer();
    expect(h.reads()).toBe(2);
    // nothing arrived during the second read: nothing more is owed
    h.answer();
    expect(h.reads()).toBe(2);
    // a read the screen itself started (a command's, Refresh) is waited for in the same way
    h.read.busy = true;
    h.last().emit('changed');
    h.last().emit('changed');
    expect(h.reads()).toBe(2);
    h.answer();
    expect(h.reads()).toBe(3);
    // after the screen closed, an owed read is not made
    h.last().emit('changed');
    h.connection.stop();
    h.answer();
    expect(h.reads()).toBe(3);
    await Promise.resolve();
  });

  it('a changed before the first sync is not a stream this screen trusts: no read', () => {
    const h = harness();
    h.connection.start();
    h.last().emit('changed');
    expect(h.reads()).toBe(0);
    expect(h.states).toEqual([]);
  });

  it('a stream the server ended is opened again at once, and its sync reads again', async () => {
    const h = harness();
    h.connection.start();
    h.last().emit('sync');
    h.answer();
    h.clock.now += MIN_STREAM_LIFE_MS;
    await h.last().finish({ kind: 'ended' });
    expect(h.streams).toHaveLength(2);
    expect(h.states).toEqual(['on']);
    expect(h.reports).toEqual(['live_refresh_connected']);
    h.last().emit('sync');
    expect(h.reads()).toBe(2);
    expect(h.reports).toEqual(['live_refresh_connected', 'live_refresh_connected']);
    // the old stream is no longer heard
    h.streams[0]?.emit('changed');
    expect(h.reads()).toBe(2);
  });

  it('a stream that ended sooner than the bound, or before its sync, is not opened again by itself', async () => {
    const early = harness();
    early.connection.start();
    early.last().emit('sync');
    early.clock.now += MIN_STREAM_LIFE_MS - 1;
    await early.last().finish({ kind: 'ended' });
    expect(early.streams).toHaveLength(1);
    expect(early.states).toEqual(['on', 'lost']);
    expect(early.reports).toEqual(['live_refresh_connected', 'live_refresh_lost']);

    const silent = harness();
    silent.connection.start();
    silent.clock.now += MIN_STREAM_LIFE_MS * 10;
    await silent.last().finish({ kind: 'ended' });
    expect(silent.streams).toHaveLength(1);
    expect(silent.states).toEqual(['lost']);
  });

  it('failed, 401 and 503 are lost: opened again only when the screen says so', async () => {
    const ends: StatusStreamEnd[] = [
      { kind: 'failed' },
      { kind: 'refused', status: 401 },
      { kind: 'refused', status: 503 },
      { kind: 'refused', status: 500 },
    ];
    for (const end of ends) {
      const h = harness();
      h.connection.start();
      await h.last().finish(end);
      expect(h.streams, JSON.stringify(end)).toHaveLength(1);
      expect(h.states).toEqual(['lost']);
      expect(h.reports).toEqual(['live_refresh_lost']);
      expect(h.reads()).toBe(0);
      // online, visible or Refresh: one new stream, whose sync reads again
      h.connection.start();
      expect(h.streams).toHaveLength(2);
      h.last().emit('sync');
      expect(h.states).toEqual(['lost', 'on']);
      expect(h.reads()).toBe(1);
    }
  });

  it('no stream on this server (404, or 204 from the app server) and 403 switch live refresh off, silently', async () => {
    for (const status of [404, 204, 403]) {
      const h = harness();
      h.connection.start();
      await h.last().finish({ kind: 'refused', status });
      expect(h.states).toEqual(['off']);
      expect(h.reports).toEqual([]);
      h.connection.start();
      h.connection.start();
      expect(h.streams, String(status)).toHaveLength(1);
    }
  });

  it('stop closes the stream; nothing is read, reported or opened after it', async () => {
    const h = harness();
    h.connection.start();
    h.last().emit('sync');
    h.connection.stop();
    expect(h.last().closed).toBe(true);
    h.last().emit('changed');
    await h.last().finish({ kind: 'ended' });
    h.connection.start();
    expect(h.streams).toHaveLength(1);
    expect(h.reads()).toBe(1);
    expect(h.states).toEqual(['on']);
    expect(h.reports).toEqual(['live_refresh_connected']);
  });
});
