'use client';

import {
  type ApiClient,
  type StatusStream,
  type StatusStreamEvent,
  type StreamingApiClient,
  canOpenStreams,
} from '@fixora/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useServices } from './app-context';

/**
 * Live refresh of one screen (FIX-OPSW-014 D-6, D-7; OD-W8-20 A). The stream only says "read again":
 * every `sync` and every `changed` calls the screen's own read, and what is shown is that read's
 * answer, never a notice's content (the reader hands none over).
 *
 * Notices are coalesced by the read itself: while the screen's read is in flight a further event only
 * marks that another read is owed, and one read follows when the first has answered. So a burst of
 * notices never discards a read before it answers, and the screen's actions (which wait for a read
 * in flight) are not held off by other people's activity for longer than two reads.
 *
 * There is no timer and no retry by time:
 * - the stream is opened once the screen's first read has answered;
 * - `ended` (the server closed a stream that had opened: its lifetime, a deploy) reconnects at once,
 *   and the new connection's `sync` reads again;
 * - a stream that failed, was refused, or ended sooner than `MIN_STREAM_LIFE_MS` after it opened is
 *   not retried by itself: it is opened again when the browser reports `online`, when the tab becomes
 *   visible, or on Refresh, each of which already reads again;
 * - "no stream here" (404 from the API, 204 from this application's server for the same, plan D-2
 *   and D-11) and 403 switch live refresh off until the screen is opened again, and the screen
 *   works as it did before this row.
 */

/** `off`: not available here. `on`: a stream is open. `lost`: it was open or wanted and is not now. */
export type LiveState = 'off' | 'on' | 'lost';

export type OpenLiveStream = (onEvent: (event: StatusStreamEvent) => void) => StatusStream;

/**
 * A stream the server ended sooner than this after it opened is treated as failed, so a server or
 * a proxy that closes every stream at once cannot make the screen reconnect in a loop. An
 * implementation bound, not a policy and not a retry interval: nothing is scheduled by it.
 */
export const MIN_STREAM_LIFE_MS = 5000;

export interface LiveRefreshInput {
  /** Opens the screen's stream; `undefined` until the first read answered, or where none exists. */
  readonly open: OpenLiveStream | undefined;
  /** The screen's own read. */
  readonly refresh: () => void;
  /** Whether a read of the screen is in flight (`useRead`'s `busy`). */
  readonly busy: boolean;
  /** The screen's route, for the two reports. */
  readonly route: string;
  /** Test seam: the clock `MIN_STREAM_LIFE_MS` is measured on. */
  readonly now?: () => number;
}

export interface LiveRefresh {
  readonly state: LiveState;
  /** Opens the stream again if it is not open (the screen's Refresh calls it). */
  readonly reconnect: () => void;
}

/** The opener of one stream operation of the generated client, or `undefined` for a client without streams. */
export function useStreamOpener(
  api: ApiClient | undefined,
  build: (client: StreamingApiClient, onEvent: (event: StatusStreamEvent) => void) => StatusStream,
  enabled: boolean,
): OpenLiveStream | undefined {
  return useMemo(() => {
    if (!enabled || api === undefined || !canOpenStreams(api)) return undefined;
    return (onEvent) => build(api, onEvent);
  }, [api, build, enabled]);
}

/** What one screen's live connection needs; pure of React, so the rules are tested as they are. */
export interface LiveConnectionInput {
  readonly open: OpenLiveStream;
  readonly refresh: () => void;
  /** Whether a read of the screen is in flight now. */
  readonly busy: () => boolean;
  readonly onState: (state: LiveState) => void;
  readonly report: (name: 'live_refresh_connected' | 'live_refresh_lost') => void;
  readonly now: () => number;
}

export interface LiveConnection {
  /** Opens the stream unless one is open or live refresh is over for this screen. */
  start(): void;
  /** The screen's read answered: the one read owed for the events that arrived meanwhile is made. */
  settled(): void;
  /** The screen closed: the stream is closed and nothing more is heard or reported. */
  stop(): void;
}

/** The rules of FIX-OPSW-014 D-6 for one screen's stream. */
export function createLiveConnection(input: LiveConnectionInput): LiveConnection {
  let current: StatusStream | undefined;
  let over = false; // the screen closed, or the server said there is no stream for this person
  let reading = false; // a read this connection asked for has not answered yet
  let owed = false; // an event arrived while a read was in flight
  // D-7: a notice only triggers the read the screen already makes
  function read(): void {
    if (reading || input.busy()) {
      owed = true;
      return;
    }
    reading = true;
    input.refresh();
  }
  function start(): void {
    if (over || current !== undefined) return;
    const openedAt = input.now();
    let synced = false;
    const heard: { stream?: StatusStream } = {};
    const stream = input.open((event) => {
      // a stream that was replaced or closed is no longer heard
      if (over || current !== heard.stream) return;
      if (!synced && event.kind !== 'sync') return;
      if (!synced) {
        synced = true;
        input.onState('on');
        input.report('live_refresh_connected');
      }
      read();
    });
    heard.stream = stream;
    current = stream;
    void stream.done.then((end) => {
      if (current !== stream) return;
      current = undefined;
      if (over || end.kind === 'closed') return;
      // 204 is the application server's "the API has no such stream"; 404 the API's own
      if (end.kind === 'refused' && [204, 403, 404].includes(end.status)) {
        over = true;
        input.onState('off');
        return;
      }
      if (end.kind === 'ended' && synced && input.now() - openedAt >= MIN_STREAM_LIFE_MS) {
        start();
        return;
      }
      input.onState('lost');
      input.report('live_refresh_lost');
    });
  }
  return {
    start,
    settled() {
      reading = false;
      if (over || !owed) return;
      owed = false;
      read();
    },
    stop() {
      over = true;
      owed = false;
      const stream = current;
      current = undefined;
      stream?.close();
    },
  };
}

export function useLiveRefresh(input: LiveRefreshInput): LiveRefresh {
  const { open, route } = input;
  const { reporter } = useServices();
  // the state of one opener's stream: another opener (another record) starts from `off`
  const [held, setHeld] = useState<{ readonly of: OpenLiveStream; readonly state: LiveState }>();
  // the screen's read and the clock, kept current without reopening the stream
  const refresh = useRef(input.refresh);
  const now = useRef(input.now ?? Date.now);
  useEffect(() => {
    refresh.current = input.refresh;
    now.current = input.now ?? Date.now;
  }, [input.refresh, input.now]);
  const busy = useRef(input.busy);
  const connect = useRef<() => void>(() => undefined);
  const settled = useRef<() => void>(() => undefined);
  // the read answered (or one began): tell the connection, which makes the read it owes
  useEffect(() => {
    busy.current = input.busy;
    if (!input.busy) settled.current();
  }, [input.busy]);

  useEffect(() => {
    if (open === undefined) return;
    const connection = createLiveConnection({
      open,
      refresh: () => {
        // in flight from this call on, before the next render says so
        busy.current = true;
        refresh.current();
      },
      busy: () => busy.current,
      onState: (state) => {
        setHeld({ of: open, state });
      },
      report: (name) => {
        reporter.report({
          kind: name === 'live_refresh_lost' ? 'error' : 'funnel',
          name,
          route,
        });
      },
      now: () => now.current(),
    });
    const start = (): void => {
      connection.start();
    };
    connect.current = start;
    settled.current = () => {
      connection.settled();
    };
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') start();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', start);
    start();
    return () => {
      connect.current = () => undefined;
      settled.current = () => undefined;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', start);
      connection.stop();
    };
  }, [open, reporter, route]);

  const reconnect = useCallback(() => {
    connect.current();
  }, []);
  return { state: held !== undefined && held.of === open ? held.state : 'off', reconnect };
}
