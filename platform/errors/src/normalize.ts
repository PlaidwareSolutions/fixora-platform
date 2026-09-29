import { AppError } from './app-error.js';
import { type ErrorDefinition, defineError } from './definition.js';

/**
 * The only built-in application error (approved decision S-7): the public face of any thrown
 * value that is not an `AppError`. Every such value, whether an `Error`, a string, `null` or
 * anything else, becomes this same code, status, message and (absent) details; the original value
 * stays on `cause` for the server-side log and never reaches a client.
 */
export const INTERNAL_UNEXPECTED: ErrorDefinition = defineError({
  code: 'INTERNAL_UNEXPECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'An unexpected error occurred.',
  owner: 'FIX-PLAT-003',
  description:
    'Fallback for a thrown value that is not an AppError. The value is kept on cause and never serialised.',
});

/**
 * True for an `AppError` of this package. Inspecting a hostile value (a Proxy whose prototype
 * trap throws) counts as "not an AppError" rather than propagating, so normalisation stays
 * non-throwing.
 */
export function isAppError(value: unknown): value is AppError {
  try {
    return value instanceof AppError;
  } catch {
    return false;
  }
}

/**
 * Normalises any thrown value: an `AppError` is returned unchanged; everything else is wrapped
 * in `INTERNAL_UNEXPECTED` with the value as `cause`. Non-throwing for every input. Workers use
 * `toAppError(value).retryable` as their failure classification without any HTTP concept.
 */
export function toAppError(value: unknown): AppError {
  return isAppError(value) ? value : new AppError(INTERNAL_UNEXPECTED, { cause: value });
}
