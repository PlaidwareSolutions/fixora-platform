import type { JsonObject } from '@fixora/shared-types';

import type { ErrorDefinition } from './definition.js';
import type { ErrorCategory, ErrorStatus } from './taxonomy.js';

/** The `error` block of the API error envelope (API & Contract Specification section 6). */
export interface ErrorBody {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly details?: JsonObject;
}

export interface AppErrorOptions {
  /**
   * CLIENT-VISIBLE structured data specific to this occurrence, for example the current version
   * a stale command conflicted with. The JSON type fixes the shape only; the caller keeps
   * secrets, credentials, RESTRICTED data, stack traces, raw provider responses and internal
   * diagnostics out of it. Shallow-copied and frozen on the error.
   */
  readonly details?: JsonObject;
  /**
   * The names in `details.fields` that the caller made up: fields no operation defines. A name is
   * text the caller chose, so the log line counts these and never repeats them (`describeError`); the
   * answer to the caller is unchanged. Whoever puts a sent name in `details.fields` lists it here.
   */
  readonly unknownFields?: readonly string[];
  /** The internal reason, kept on `Error.cause` for server-side logging. Never serialised. */
  readonly cause?: unknown;
}

/**
 * A stable application error: an occurrence of a definition. Its code, category, status,
 * retryability and message come from the definition and cannot vary per occurrence (S-5, S-6);
 * `details`, `unknownFields` and `cause` are the only per-occurrence data. Serialising it yields the public body
 * only, so the cause and the stack cannot leak through `JSON.stringify` by accident.
 */
export class AppError extends Error {
  override readonly name = 'AppError';
  readonly definition: ErrorDefinition;
  readonly details: JsonObject | undefined;
  /** The names in `details.fields` the caller made up; empty when there is none. Never serialised. */
  readonly unknownFields: readonly string[];

  constructor(definition: ErrorDefinition, options: AppErrorOptions = {}) {
    super(definition.message, 'cause' in options ? { cause: options.cause } : undefined);
    this.definition = definition;
    this.details =
      options.details === undefined ? undefined : Object.freeze({ ...options.details });
    this.unknownFields = Object.freeze([...(options.unknownFields ?? [])]);
  }

  get code(): string {
    return this.definition.code;
  }

  get category(): ErrorCategory {
    return this.definition.category;
  }

  get status(): ErrorStatus {
    return this.definition.status;
  }

  get retryable(): boolean {
    return this.definition.retryable;
  }

  get owner(): string {
    return this.definition.owner;
  }

  /** The public `error` block: code, message, retryable and details. Never cause or stack. */
  toJSON(): ErrorBody {
    return toErrorBody(this);
  }
}

/** Builds the public `error` block; `details` is present only when the occurrence carries some. */
export function toErrorBody(error: AppError): ErrorBody {
  const { code, message, retryable, details } = error;
  const body: ErrorBody =
    details === undefined ? { code, message, retryable } : { code, message, retryable, details };
  return Object.freeze(body);
}
