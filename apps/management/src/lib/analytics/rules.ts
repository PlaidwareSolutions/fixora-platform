import type {
  AnalyticsCatalogMetric,
  AnalyticsCatalogProjection,
  AnalyticsCatalogVersion,
  AnalyticsDisplayedValue,
} from '@fixora/api-client';

import { dayText, whenText } from '../when';

/**
 * The words and the small presentation rules of the analytics screens (FIX-MGMT-011 D-4 to D-8).
 * Nothing here decides what may be shown: whether a figure is shown or withheld is the server's
 * answer (OD-W9-15), and this file only turns that answer into words. A value the server marks
 * shown is still printed only when it is a well-formed count, so a malformed answer reads as
 * withheld and never as a number (fail closed).
 */

export const METRIC_DEFINE_PERMISSION = 'analytics-metric.define';
export const PROJECTION_REBUILD_PERMISSION = 'analytics-projection.rebuild';

export const WITHHELD_STANDING_TEXT =
  'Every count, rate and density is withheld while the server gives no smallest group that may be shown. These pages then show what is measured and whether it is up to date, and no figure.';

/** What the composed minimum means for a reader. */
export function minimumText(minimum: number | null): string {
  return minimum === null
    ? WITHHELD_STANDING_TEXT
    : `A figure is shown only when each count it is made of is at least ${String(minimum)}, and it is shown rounded down to a multiple of ${String(minimum)}. A smaller one is withheld. A count is of events: ${String(minimum)} events can come from fewer than ${String(minimum)} homes. These pages add no arithmetic of their own.`;
}

const METRIC_WORDS: Readonly<Record<string, string>> = Object.freeze({
  SAFETY_ESCALATIONS: 'Safety escalations',
  HUMAN_REVIEW_RATE: 'Human review rate',
  MANUAL_DISPATCHES: 'Manual dispatches',
  JOB_OFFER_ACCEPTANCE_RATE: 'Job offer acceptance rate',
  BOOKING_CONVERSION_RATE: 'Booking conversion rate',
});

/** A code as words, for a code this build has no words for. */
const codeWords = (code: string): string => {
  const lower = code.toLowerCase().replaceAll('_', ' ');
  return `${lower.slice(0, 1).toUpperCase()}${lower.slice(1)}`;
};

/** A metric's name in this app's own words, if it has any for the key. */
export const ownMetricWords = (metricKey: string): string | undefined =>
  Object.hasOwn(METRIC_WORDS, metricKey) ? METRIC_WORDS[metricKey] : undefined;

export const metricWords = (metricKey: string): string =>
  ownMetricWords(metricKey) ?? codeWords(metricKey);

export const kindWords = (kind: string): string =>
  kind === 'COUNT'
    ? 'A count of events'
    : kind === 'RATIO'
      ? 'One count of events over another'
      : codeWords(kind);

export const sourceWords = (source: string): string =>
  source === 'INITIAL_DEPLOYMENT_SPECIFICATION_48'
    ? 'the initial deployment specification'
    : source === 'MASTER_BUSINESS_PLAN'
      ? 'the master business plan'
      : codeWords(source);

type ProjectionState = AnalyticsCatalogProjection['state'];

export const projectionStateWords = (state: ProjectionState): string =>
  state === null
    ? 'Not created yet: the scheduled calculation has not run'
    : state === 'PENDING'
      ? 'Waiting for its first build'
      : state === 'CURRENT'
        ? 'Up to date'
        : state === 'STALE'
          ? 'Out of date'
          : 'Being rebuilt';

/** A rebuild starts only from these states (the server refuses the others). */
export const mayRebuild = (state: ProjectionState): boolean =>
  state === 'CURRENT' || state === 'STALE';

const WITHHELD_WORDS: Readonly<Record<string, string>> = Object.freeze({
  MINIMUM_GROUP_SIZE_UNDECIDED: 'Withheld: no smallest group is set',
  BELOW_MINIMUM_GROUP_SIZE: 'Withheld: too few to show',
  PROJECTION_NOT_CURRENT: 'Withheld: the counts are not up to date',
});
export const WITHHELD = 'Withheld';

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * The value as the server answered it. A shown count is its number; a shown ratio is its two counts
 * as sent ("12 of 40"), never a percentage worked out here. Anything else reads as withheld.
 */
export function valueText(value: AnalyticsDisplayedValue, kind: string): string {
  if (value.status !== 'SHOWN') {
    const reason = value.reason;
    return (
      (reason !== undefined && Object.hasOwn(WITHHELD_WORDS, reason)
        ? WITHHELD_WORDS[reason]
        : undefined) ?? WITHHELD
    );
  }
  if (!isCount(value.numerator)) return WITHHELD;
  if (kind === 'COUNT') return String(value.numerator);
  if (kind === 'RATIO' && isCount(value.denominator)) {
    return `${String(value.numerator)} of ${String(value.denominator)}`;
  }
  return WITHHELD;
}

export const isShown = (value: AnalyticsDisplayedValue, kind: string): boolean =>
  !valueText(value, kind).startsWith(WITHHELD);

export const shortId = (id: string): string => id.slice(0, 8);

/** Where a value is of: a service region, a market, or the whole platform. Never finer. */
export function placeText(value: {
  readonly market_id: string | null;
  readonly service_region_id: string | null;
}): string {
  if (value.service_region_id !== null) return `Service region ${shortId(value.service_region_id)}`;
  if (value.market_id !== null) return `Market ${shortId(value.market_id)}`;
  return 'All markets';
}

export const at = (value: string | null): string => whenText(value, 'not yet');

const DAY_MS = 86_400_000;

/** A figure is of one closed day, and the server counts its days in UTC: the day is said, not two moments. */
export const periodText = (start: string, end: string): string => {
  const from = Date.parse(start);
  return from % DAY_MS === 0 && Date.parse(end) - from === DAY_MS
    ? `${dayText(start, 'UTC')} (UTC day)`
    : `${at(start)} to ${at(end)}`;
};

/** The newest version of a metric that is recorded, if any. */
export function recordedVersion(
  metric: AnalyticsCatalogMetric,
): AnalyticsCatalogVersion | undefined {
  return metric.versions.filter((version) => version.defined_at !== null).at(-1);
}

/**
 * The version `DefineMetric` would record next: the one after the newest recorded, when the metric
 * list holds it. Undefined when every listed version is recorded.
 */
export function nextVersion(metric: AnalyticsCatalogMetric): AnalyticsCatalogVersion | undefined {
  const next = (recordedVersion(metric)?.definition_version ?? 0) + 1;
  return metric.versions.find(
    (version) => version.definition_version === next && version.defined_at === null,
  );
}

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** A metric key read from a path; anything else reads nothing. */
export function metricKeyOf(raw: string): string | undefined {
  try {
    const decoded = decodeURIComponent(raw);
    return CODE.test(decoded) ? decoded : undefined;
  } catch {
    return undefined;
  }
}

export const MAX_REASON_LENGTH = 1000;
const CONTROL = /\p{Cc}/u;

export function reasonProblem(reason: string): string | undefined {
  if (reason.trim() === '') return 'Give a reason.';
  if (reason.length > MAX_REASON_LENGTH) return `At most ${String(MAX_REASON_LENGTH)} characters.`;
  if (CONTROL.test(reason)) return 'One line, with no control characters.';
  return undefined;
}
