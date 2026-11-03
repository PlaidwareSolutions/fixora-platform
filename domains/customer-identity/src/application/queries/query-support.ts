import { isUuid } from '../../domain/value-objects/identifiers.js';
import { requestInvalid } from '../commands/command-support.js';

/**
 * What the queries share (FIX-ID-002 decision D5): each opens its own read transaction on the
 * database it is given and returns a frozen DTO, never a row.
 */

/** The acting user's id, from the pipeline's resolved actor; anything else is a programming error. */
export function assertUserId(value: unknown, operation: string): string {
  if (!isUuid(value)) throw new TypeError(`${operation}: userId must be a lowercase uuid`);
  return value;
}

/** A path id: a lowercase uuid, or `IDENTITY_REQUEST_INVALID` naming the parameter. */
export function readQueryPathId(value: unknown, field: string): string {
  if (!isUuid(value)) throw requestInvalid([field]);
  return value;
}
