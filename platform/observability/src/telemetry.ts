import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import { toAppError } from '@fixora/platform-errors';

import { getContext } from './async-context.js';
import type { ServiceIdentity } from './identity.js';
import type { Logger } from './logger.js';

/**
 * Vendor-neutral telemetry (FIX-OBS-002): metrics, spans and error reports, each stamped with the
 * deployable's identity and the ambient request correlation, handed to one exporter. No vendor, SDK,
 * configuration or endpoint lives here; a vendor exporter is an adapter added when the owner selects
 * the vendor (Constitution section 33).
 */

/** A dotted lower-case name: `http.server.requests`. */
const INSTRUMENT_NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
const LABEL_KEY = /^[a-z][a-z0-9_]{0,31}$/;
const LABEL_VALUE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SPAN_NAME = /^[A-Za-z][A-Za-z0-9._:/-]{0,127}$/;
export const TELEMETRY_UNITS = Object.freeze(['1', 'ms', 'By'] as const);
export type TelemetryUnit = (typeof TELEMETRY_UNITS)[number];

export interface InstrumentDefinition {
  readonly kind: 'counter' | 'histogram' | 'gauge';
  readonly name: string;
  readonly unit: TelemetryUnit;
  readonly description: string;
  /** The closed set of label keys a recording may carry. */
  readonly labels: readonly string[];
}

type InstrumentInput = Omit<InstrumentDefinition, 'kind'>;

function define(kind: InstrumentDefinition['kind'], input: InstrumentInput): InstrumentDefinition {
  if (!INSTRUMENT_NAME.test(input.name)) {
    throw new TypeError(
      `define${kind}: name must be dotted lower-case segments, such as http.server.requests`,
    );
  }
  if (!TELEMETRY_UNITS.some((unit) => unit === input.unit)) {
    throw new TypeError(`define${kind}: unit must be one of ${TELEMETRY_UNITS.join(', ')}`);
  }
  if (typeof input.description !== 'string' || input.description.trim() === '') {
    throw new TypeError(`define${kind}: description must be non-empty`);
  }
  const keys = new Set<string>();
  for (const key of input.labels) {
    // an identifier is never a metric label: it belongs to spans and logs (D3)
    if (!LABEL_KEY.test(key) || key.endsWith('_id') || key === 'id' || keys.has(key)) {
      throw new TypeError(
        `define${kind}: label "${key}" must be a unique lower-case key that does not name an identifier`,
      );
    }
    keys.add(key);
  }
  return Object.freeze({ kind, ...input, labels: Object.freeze([...input.labels]) });
}

/** A monotonically increasing count (requests, failures). */
export function defineCounter(input: InstrumentInput): InstrumentDefinition {
  return define('counter', input);
}

/** A distribution of measured values (durations, sizes). */
export function defineHistogram(input: InstrumentInput): InstrumentDefinition {
  return define('histogram', input);
}

/**
 * A level sampled at a moment, which goes up and down: a backlog, an age, a count of open failures
 * (FIX-OBS-003, decision D1).
 */
export function defineGauge(input: InstrumentInput): InstrumentDefinition {
  return define('gauge', input);
}

export type TelemetryLabels = Readonly<Record<string, string>>;

/** What every record carries: the deployable and the request it belongs to (D2). */
export interface TelemetryResource {
  readonly service_name: string;
  readonly service_version: string;
  readonly environment: string;
}

interface Correlation {
  readonly correlation_id?: string;
  readonly request_id?: string;
  readonly causation_id?: string;
}

export type TelemetryRecord =
  | ({
      readonly kind: 'metric';
      readonly instrument: 'counter' | 'histogram' | 'gauge';
      readonly name: string;
      readonly unit: TelemetryUnit;
      readonly value: number;
      readonly labels: TelemetryLabels;
      readonly resource: TelemetryResource;
    } & Correlation)
  | ({
      readonly kind: 'span';
      readonly name: string;
      readonly span_id: string;
      readonly parent_span_id?: string;
      readonly duration_ms: number;
      readonly status: 'ok' | 'error';
      readonly error_code?: string;
      readonly resource: TelemetryResource;
    } & Correlation)
  | ({
      readonly kind: 'error';
      readonly operation: string;
      readonly error_code: string;
      readonly category: string;
      readonly status: number;
      readonly retryable: boolean;
      readonly owner: string;
      readonly resource: TelemetryResource;
    } & Correlation);

/**
 * Where records go (D6). An exporter must not block its caller; one that throws is isolated by the
 * telemetry, which never fails the operation it observes.
 */
export interface TelemetryExporter {
  export(record: TelemetryRecord): void;
}

export const NOOP_EXPORTER: TelemetryExporter = Object.freeze({ export: () => undefined });

/**
 * Writes every record as one `debug` line (D6): the Day-1 sink while no vendor is selected, visible
 * when an environment enables debug and free otherwise. The record is already free of identifiers in
 * labels and of error messages, causes and stacks.
 */
export function createLogExporter(logger: Logger): TelemetryExporter {
  const log = logger.child({ component: 'telemetry' });
  return Object.freeze({
    export(record: TelemetryRecord): void {
      if (!log.isEnabled('debug')) return;
      // the logger already carries the identity, so the resource is not repeated
      const fields: Record<string, unknown> = { ...record };
      delete fields.resource;
      delete fields.kind;
      log.debug(`telemetry ${record.kind}`, fields as never);
    },
  });
}

export interface Counter {
  add(value?: number, labels?: TelemetryLabels): void;
}

export interface Histogram {
  record(value: number, labels?: TelemetryLabels): void;
}

export interface Gauge {
  /** The level now; the last value set is the current one. */
  set(value: number, labels?: TelemetryLabels): void;
}

export interface Telemetry {
  counter(definition: InstrumentDefinition): Counter;
  histogram(definition: InstrumentDefinition): Histogram;
  gauge(definition: InstrumentDefinition): Gauge;
  /**
   * Times `fn` as a span nested under the current one; its rejection is recorded and rethrown. When
   * `fn` resolves, `errorOf` may name the error its result stands for (a request answered 5xx), which
   * marks the span `error` with that error's code.
   */
  span<T>(name: string, fn: () => Promise<T>, errorOf?: (result: T) => unknown): Promise<T>;
  /** Records an error by its taxonomy facts only: code, category, status, retryable, owner (D5). */
  reportError(error: unknown, options: { readonly operation: string }): void;
}

const spans = new AsyncLocalStorage<string>();

function correlation(): Correlation {
  const context = getContext();
  if (context === undefined) return {};
  return {
    correlation_id: context.correlation_id,
    ...(context.request_id === undefined ? {} : { request_id: context.request_id }),
    ...(context.causation_id === undefined ? {} : { causation_id: context.causation_id }),
  };
}

function checkLabels(definition: InstrumentDefinition, labels: TelemetryLabels): void {
  for (const [key, value] of Object.entries(labels)) {
    if (!definition.labels.includes(key) || typeof value !== 'string' || !LABEL_VALUE.test(value)) {
      throw new TypeError(
        `${definition.name}: label "${key}" is not declared or its value is outside the label grammar`,
      );
    }
  }
}

export interface CreateTelemetryOptions {
  readonly identity: ServiceIdentity;
  readonly exporter: TelemetryExporter;
  /** A monotonic clock in milliseconds; `performance.now` by default. */
  readonly now?: () => number;
}

/** The telemetry of one deployable (D2). */
export function createTelemetry(options: CreateTelemetryOptions): Telemetry {
  const resource: TelemetryResource = Object.freeze({
    service_name: options.identity.service_name,
    service_version: options.identity.service_version,
    environment: options.identity.environment,
  });
  const { exporter } = options;
  const now = options.now ?? ((): number => performance.now());
  const emit = (record: TelemetryRecord): void => {
    try {
      exporter.export(Object.freeze(record));
    } catch {
      // telemetry never fails the operation it observes (D6)
    }
  };
  const metric = (
    definition: InstrumentDefinition,
    value: number,
    labels: TelemetryLabels,
  ): void => {
    checkLabels(definition, labels);
    if (!Number.isFinite(value) || (definition.kind === 'counter' && value < 0)) {
      throw new TypeError(
        `${definition.name}: value must be finite${definition.kind === 'counter' ? ' and not negative' : ''}`,
      );
    }
    emit({
      kind: 'metric',
      instrument: definition.kind,
      name: definition.name,
      unit: definition.unit,
      value,
      labels: Object.freeze({ ...labels }),
      resource,
      ...correlation(),
    });
  };
  return Object.freeze({
    counter(definition: InstrumentDefinition): Counter {
      if (definition.kind !== 'counter')
        throw new TypeError('counter: needs a defineCounter definition');
      return Object.freeze({
        add: (value = 1, labels: TelemetryLabels = {}) => {
          metric(definition, value, labels);
        },
      });
    },
    histogram(definition: InstrumentDefinition): Histogram {
      if (definition.kind !== 'histogram')
        throw new TypeError('histogram: needs a defineHistogram definition');
      return Object.freeze({
        record: (value: number, labels: TelemetryLabels = {}) => {
          metric(definition, value, labels);
        },
      });
    },
    gauge(definition: InstrumentDefinition): Gauge {
      if (definition.kind !== 'gauge') throw new TypeError('gauge: needs a defineGauge definition');
      return Object.freeze({
        set: (value: number, labels: TelemetryLabels = {}) => {
          metric(definition, value, labels);
        },
      });
    },
    async span<T>(
      name: string,
      fn: () => Promise<T>,
      errorOf?: (result: T) => unknown,
    ): Promise<T> {
      if (!SPAN_NAME.test(name))
        throw new TypeError('span: name must be a short token such as http.request');
      const spanId = randomUUID();
      const parent = spans.getStore();
      const started = now();
      const record = (status: 'ok' | 'error', errorCode?: string): void => {
        emit({
          kind: 'span',
          name,
          span_id: spanId,
          ...(parent === undefined ? {} : { parent_span_id: parent }),
          duration_ms: Math.max(0, Math.round((now() - started) * 1000) / 1000),
          status,
          ...(errorCode === undefined ? {} : { error_code: errorCode }),
          resource,
          ...correlation(),
        });
      };
      try {
        const result = await spans.run(spanId, fn);
        const failed = errorOf?.(result);
        if (failed === undefined) record('ok');
        else record('error', toAppError(failed).code);
        return result;
      } catch (error) {
        record('error', toAppError(error).code);
        throw error;
      }
    },
    reportError(error: unknown, reportOptions: { readonly operation: string }): void {
      if (!SPAN_NAME.test(reportOptions.operation)) {
        // the operation is a static token, never a path, an identifier or a message (D5)
        throw new TypeError('reportError: operation must be a short token such as api.request');
      }
      const appError = toAppError(error);
      emit({
        kind: 'error',
        operation: reportOptions.operation,
        error_code: appError.code,
        category: appError.category,
        status: appError.status,
        retryable: appError.retryable,
        owner: appError.owner,
        resource,
        ...correlation(),
      });
    },
  });
}

/**
 * Telemetry that records nothing: for a composition that has none (tests, a library default). It
 * still checks instrument definitions and runs every span's work.
 */
export const NOOP_TELEMETRY: Telemetry = Object.freeze({
  counter(definition: InstrumentDefinition): Counter {
    if (definition.kind !== 'counter')
      throw new TypeError('counter: needs a defineCounter definition');
    return Object.freeze({ add: () => undefined });
  },
  histogram(definition: InstrumentDefinition): Histogram {
    if (definition.kind !== 'histogram') {
      throw new TypeError('histogram: needs a defineHistogram definition');
    }
    return Object.freeze({ record: () => undefined });
  },
  gauge(definition: InstrumentDefinition): Gauge {
    if (definition.kind !== 'gauge') throw new TypeError('gauge: needs a defineGauge definition');
    return Object.freeze({ set: () => undefined });
  },
  span: <T>(_name: string, fn: () => Promise<T>): Promise<T> => fn(),
  reportError: () => undefined,
});
