import { isRecord } from '@fixora/shared-types';

/** The resource a stream shows, as `authorize` names it: `{ type, id }` within the same bounds. */
export interface StreamResource {
  readonly type: string;
  readonly id: string;
}

/**
 * A status notice (FIX-API-006, decision D4): the resource whose authoritative state changed and,
 * when the owning domain knows it, the version it changed to. It never carries the state itself:
 * the client refetches the resource, which is the truth (API & Contract Specification section 21).
 */
export interface StatusNotice {
  readonly resource: StreamResource;
  /** The record's version after the change (FIX-API-004), when it has one. */
  readonly version?: number;
}

export const MAX_STREAM_RESOURCE_TYPE_LENGTH = 64;
export const MAX_STREAM_RESOURCE_ID_LENGTH = 256;
const RESOURCE_TYPE = /^[a-z][a-z0-9_-]*$/;
const CONTROL_CHARACTER = /\p{Cc}/u;

/** Reads a resource reference into a frozen `{ type, id }`, or `undefined` when it is not one. */
export function readStreamResource(value: unknown): StreamResource | undefined {
  if (!isRecord(value)) return undefined;
  const { type, id } = value;
  if (
    typeof type !== 'string' ||
    type.length > MAX_STREAM_RESOURCE_TYPE_LENGTH ||
    !RESOURCE_TYPE.test(type) ||
    typeof id !== 'string' ||
    id.trim() === '' ||
    id.length > MAX_STREAM_RESOURCE_ID_LENGTH ||
    CONTROL_CHARACTER.test(id)
  ) {
    return undefined;
  }
  return Object.freeze({ type, id });
}

/** Reads a notice into a frozen copy with the two fields only, or `undefined` when it is not one. */
export function readStatusNotice(value: unknown): StatusNotice | undefined {
  if (!isRecord(value)) return undefined;
  const resource = readStreamResource(value.resource);
  if (resource === undefined) return undefined;
  const { version } = value;
  if (version === undefined) return Object.freeze({ resource });
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)
    return undefined;
  return Object.freeze({ resource, version });
}
