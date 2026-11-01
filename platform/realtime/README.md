# @fixora/platform-realtime

The realtime status-stream foundation of **FIX-API-006**. Some screens are better when they are told that a status changed: diagnostic progress, technician assignment, work-order or scope status, an operations queue. Server-sent events (SSE) are the approved transport for these low-frequency streams. This package holds what a stream sends and the port notices travel through; the HTTP stream mode lives in `apps/api`. The implementation record is `docs/implementation/FIX-API-006-plan.md`.

Browser-safe and non-authoritative. It performs no I/O, holds no Redis connection and chooses no vendor.

## The rule

A stream is a convenience projection, never the truth (API & Contract Specification section 21; Client & Experience Standard section 20). So:

- Every connection, a reconnect included, starts with the `sync` event: fetch the authoritative resource now.
- Each later `changed` event says only "this resource changed, at this version": fetch it again.
- A notice never carries state, there are no event ids and nothing is replayed. A missed notice can therefore never look like "nothing changed".

## What it provides

- **`StatusNotice`** `{ resource: { type, id }, version? }` and the readers `readStreamResource` and `readStatusNotice`. The resource bounds match `authorize`'s: a lower-case type of at most 64 characters, an id of at most 256 without control characters. The version is the record's version after the change (FIX-API-004), when it has one.
- **The wire format.** `STREAM_EVENTS` (`sync`, `changed`), `SSE_CONTENT_TYPE`, `formatSyncEvent`, `formatChangedEvent` (one `event:` line and one `data:` line of JSON, which escapes every line break) and `SSE_HEARTBEAT`, a comment line that keeps an idle stream open.
- **`StatusNotifier`**, the port. The owning domain's command calls `publish(notice)` after its transaction commits; a stream calls `subscribe(resource, listener)` and the returned function to stop. A listener that throws is isolated.
- **`createLocalStatusNotifier()`**, the process-local implementation: a notice reaches the streams of the instance that published it.

## Boundaries

- No stream is selected here. Each owning domain's requirement mounts its own stream and publishes its own notices.
- Cross-instance fan-out through Redis (key purpose `fanout`, non-authoritative, TTL-bound) arrives behind the same port with the first stream whose publisher runs in another process. Until then a notice published elsewhere is picked up at the next reconnect, because every connection starts with `sync`.
- WebSockets and a dedicated realtime layer stay deferred until a high-frequency need justifies them (Day-4 section 15.1).
