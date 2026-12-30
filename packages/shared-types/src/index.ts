/**
 * @fixora/shared-types - framework-neutral, browser-safe utility types and guards (FIX-REPO-003).
 *
 * This package holds no business types, contracts or error taxonomies. Those belong to their
 * owning domain, platform or contract packages.
 */
export { assertNever } from './assert-never.js';
export type { Brand } from './brand.js';
export { isRecord } from './is-record.js';
export type { WhenOptions } from './local-time.js';
export {
  SKIPPED_TIME,
  clockText,
  dayText,
  instantOfLocal,
  localInputOf,
  localTimeProblem,
  ownZone,
  twiceText,
  usableZone,
  utcText,
  whenText,
} from './local-time.js';
export type { JsonArray, JsonObject, JsonPrimitive, JsonValue } from './json.js';
