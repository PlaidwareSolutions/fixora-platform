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

/**
 * SQL: where a check stands among the others of its table: by when the provider was asked, else by when the answer
 * was kept. During a deploy the version before the counter keeps checks without the first number, and one of those
 * began before it was kept, nobody knows how long. So it may end or contradict what an earlier check showed, as if
 * it were as new as it can be; what it shows itself proves nothing (`isStartUnknownSql`).
 */
export const checkPlaceSql = (table: string, startedAt = 'started_at'): string =>
  eventOrderSql(`${table}.started_no, ${table}.kept_no`, `${table}.${startedAt}`);

/** SQL: such a check. One from before the counter has neither number, and its time decides, as before. */
export const isStartUnknownSql = (table: string): string =>
  `(${table}.started_no IS NULL AND ${table}.kept_no IS NOT NULL)`;

/** SQL: takes the next number. Never in a query that may be repeated or answered from a cache. */
export const NEXT_EVENT_ORDER_SQL = "nextval('platform.event_order_seq')::float8";

/** Whether this is a number of the counter, so that it may be written as one. */
export const isCounted = (order: unknown): order is EventOrder =>
  Number.isSafeInteger(order) && (order as number) > 0;

/** For a row that names an earlier one: its number, or `null` when only its time is known. */
export const countedOrNull = (order: EventOrder): EventOrder | null =>
  isCounted(order) ? order : null;
