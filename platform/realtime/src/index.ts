/*
 * The realtime status-stream foundation (FIX-API-006): the thin notice, the two event names, the SSE
 * wire formatting and the notifier port. A stream is a convenience projection, never the truth: every
 * connection starts with `sync` and every notice only says "refetch". The HTTP stream mode lives in
 * `apps/api`.
 */
export {
  MAX_STREAM_RESOURCE_ID_LENGTH,
  MAX_STREAM_RESOURCE_TYPE_LENGTH,
  readStatusNotice,
  readStreamResource,
} from './notice.js';
export type { StatusNotice, StreamResource } from './notice.js';
export {
  SSE_CONTENT_TYPE,
  SSE_HEARTBEAT,
  STREAM_EVENTS,
  formatChangedEvent,
  formatSyncEvent,
} from './wire.js';
export type { StreamEventName } from './wire.js';
export { createLocalStatusNotifier } from './notifier.js';
export type { LocalStatusNotifier, StatusListener, StatusNotifier } from './notifier.js';
