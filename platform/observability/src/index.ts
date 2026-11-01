/**
 * @fixora/platform-observability (FIX-PLAT-002).
 *
 * Structured JSON logging and correlation/causation context for the backend deployables,
 * server-only and framework-neutral. A bootstrap maps its loaded configuration to a
 * `ServiceIdentity`, creates a logger over a sink, and establishes the context of each unit of
 * work with `runWithContext`; every log line written inside carries the identity and the
 * context. Thrown values enter the log only through `describeError`. Nothing here selects a
 * vendor, reads configuration, wires a framework or starts a process.
 */
export { LOG_LEVELS, isLogLevel } from './levels.js';
export type { LogLevel } from './levels.js';
export { RESERVED_LOG_KEYS } from './record.js';
export type { LogFields, LogObject, LogRecord, LogScalar, LogValue } from './record.js';
export { serviceIdentityFrom } from './identity.js';
export type { ServiceIdentity } from './identity.js';
export {
  MAX_IDENTIFIER_LENGTH,
  continueCorrelation,
  createRequestContext,
  isCorrelationIds,
  isRequestContext,
} from './context.js';
export type {
  CorrelationIds,
  CreateRequestContextOptions,
  CreatedRequestContext,
  InboundCorrelationHeaders,
  LogContext,
  LogContextValue,
  RequestContext,
  RequestIdKey,
} from './context.js';
export { extendContext, getContext, runWithContext } from './async-context.js';
export { CORRELATION_HEADERS, correlationHeaders, readCorrelationHeaders } from './http.js';
export { createLogger } from './logger.js';
export type { LogBindings, Logger, LoggerOptions } from './logger.js';
export { createJsonLineSink, createMemorySink, createStdoutSink } from './sinks.js';
export type { LogSink, MemorySink } from './sinks.js';
export { REDACTED } from './normalize.js';
export { describeError } from './describe-error.js';
export type { DescribedError, ErrorLogFields } from './describe-error.js';
export { configSummaryFields } from './config-summary.js';
export { HEALTH_CHECK_STATUSES, evaluateReadiness, singleFlight } from './health.js';
export {
  NOOP_EXPORTER,
  NOOP_TELEMETRY,
  TELEMETRY_UNITS,
  createLogExporter,
  createTelemetry,
  defineCounter,
  defineGauge,
  defineHistogram,
} from './telemetry.js';
export type {
  Counter,
  CreateTelemetryOptions,
  Gauge,
  Histogram,
  InstrumentDefinition,
  Telemetry,
  TelemetryExporter,
  TelemetryLabels,
  TelemetryRecord,
  TelemetryResource,
  TelemetryUnit,
} from './telemetry.js';
export type {
  HealthCheck,
  HealthCheckResult,
  HealthCheckStatus,
  ReadinessReport,
} from './health.js';
export type { ConfigKeyFields, ConfigSummaryFields } from './config-summary.js';
