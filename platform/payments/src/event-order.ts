/**
 * The order in which a report, an answer or a check became known (G-COM-005-39; migration `0192`): a number that
 * one counter of the database gives out, so it does not follow a clock that is set back. A time still says when
 * something was, and how long ago; only this says what came first.
 *
 * What was kept before the counter has a negative number made from its time. It is older than everything that
 * the counter numbered, and among itself it keeps the order of the times, as before.
 */
export type EventOrder = number;

/** Below every number of the counter until the year 2096, and exact in a JavaScript number (microseconds). */
const BEFORE_THE_COUNTER = 4_000_000_000_000_000;

/** SQL: the order of a row, from its number and, when it has none, from its time. */
export const eventOrderSql = (no: string, at: string): string =>
  `coalesce(${no}, (extract(epoch from ${at}) * 1000000)::bigint - ${String(BEFORE_THE_COUNTER)})::float8`;

/** SQL: takes the next number. Never in a query that may be repeated or answered from a cache. */
export const NEXT_EVENT_ORDER_SQL = "nextval('platform.event_order_seq')::float8";

/** Whether this is a number of the counter, so that it may be written as one. */
export const isCounted = (order: unknown): order is EventOrder =>
  Number.isSafeInteger(order) && (order as number) > 0;

/** For a row that names an earlier one: its number, or `null` when only its time is known. */
export const countedOrNull = (order: EventOrder): EventOrder | null =>
  isCounted(order) ? order : null;
