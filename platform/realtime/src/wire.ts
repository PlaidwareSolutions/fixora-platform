import type { StatusNotice, StreamResource } from './notice.js';

/**
 * The two event names of a status stream (FIX-API-006, decision D4). `sync` is always the first event
 * of a connection, a reconnect included: fetch the authoritative resource now. `changed` follows each
 * notice: fetch it again. There is no other event, no event id and no replay.
 */
export const STREAM_EVENTS = Object.freeze({ sync: 'sync', changed: 'changed' } as const);
export type StreamEventName = (typeof STREAM_EVENTS)[keyof typeof STREAM_EVENTS];

/** The SSE media type a stream answers with. */
export const SSE_CONTENT_TYPE = 'text/event-stream; charset=utf-8';

/** A comment line: ignored by every SSE reader, it keeps an idle connection open through proxies. */
export const SSE_HEARTBEAT = ': keep-alive\n\n';

/**
 * One SSE event: `event:` and a single `data:` line of JSON. `JSON.stringify` escapes every line break,
 * so the data can never end the event early or inject another field.
 */
function formatEvent(event: StreamEventName, data: object): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** The first event of every connection. */
export function formatSyncEvent(resource: StreamResource): string {
  return formatEvent(STREAM_EVENTS.sync, { resource: { type: resource.type, id: resource.id } });
}

/** The event for one notice: only the resource and its version, never state. */
export function formatChangedEvent(notice: StatusNotice): string {
  const resource = { type: notice.resource.type, id: notice.resource.id };
  return formatEvent(
    STREAM_EVENTS.changed,
    notice.version === undefined ? { resource } : { resource, version: notice.version },
  );
}
