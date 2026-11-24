/**
 * The booking offer (FIX-HO-008 D1, D3; FIX-FUL-006 D-9): the server's statement that this result may
 * be turned into a request, read through a strict field allowlist from the answer of
 * `getBookingOffer` (`{ booking_offer }`). The client never infers eligibility and keeps no rule the
 * server owns: which blocks, how many, the zone and the part of the day are all the server's. No
 * offer, or an offer with any field malformed, is no action at all (fail closed).
 */
export type DayPart = 'MORNING' | 'AFTERNOON';

export interface AllowedWindow {
  readonly startsAt: string;
  readonly endsAt: string;
  /** FIX-FUL-006: which block of its day the window is, as the server names it (display only). */
  readonly part?: DayPart;
}

export interface BookingOffer {
  readonly propertyId: string;
  readonly tradeCode: string;
  readonly urgency: string;
  readonly maxWindows: number;
  readonly windows: readonly AllowedWindow[];
  /** FIX-FUL-006: the IANA zone the blocks are local to (the property's region): labels use it. */
  readonly timeZone: string;
  /** The server's governed commitment wording (OD-W4-08), shown as it arrived; `null` when none. */
  readonly notice: string | null;
}

// the server's own rule (apps/api routes/fulfillment.ts): any 8-4-4-4-12 hex id, no RFC version or variant
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z0-9_]{1,64}$/;
const MAX_NOTICE = 2000;
const MAX_LISTED = 200;

/** A zone the browser can format in; an unknown one refuses the offer (no label could be truthful). */
function isZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const instant = (value: unknown): number | undefined => {
  if (typeof value !== 'string' || value.length > 40) return undefined;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : at;
};

function readWindows(raw: unknown): readonly AllowedWindow[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_LISTED) return undefined;
  const seen = new Set<string>();
  const out: AllowedWindow[] = [];
  for (const item of raw as unknown[]) {
    if (!isRecord(item)) return undefined;
    const start = instant(item.starts_at);
    const end = instant(item.ends_at);
    if (start === undefined || end === undefined || end <= start) return undefined;
    const key = `${String(start)}|${String(end)}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    const part = item.part_of_day;
    if (part !== 'MORNING' && part !== 'AFTERNOON') return undefined;
    out.push({ startsAt: item.starts_at as string, endsAt: item.ends_at as string, part });
  }
  return out;
}

/** The offer on a result response, or `undefined`. Nothing outside the named fields is copied. */
export function readBookingOffer(result: unknown): BookingOffer | undefined {
  if (!isRecord(result)) return undefined;
  const raw = result.booking_offer;
  if (!isRecord(raw)) return undefined;
  const { property_id, trade_code, urgency, max_windows, allowed_windows, notice, time_zone } = raw;
  if (!isZone(time_zone)) return undefined;
  if (typeof property_id !== 'string' || !UUID.test(property_id)) return undefined;
  if (typeof trade_code !== 'string' || !CODE.test(trade_code)) return undefined;
  if (typeof urgency !== 'string' || !CODE.test(urgency)) return undefined;
  if (typeof max_windows !== 'number' || !Number.isInteger(max_windows) || max_windows < 1) {
    return undefined;
  }
  const windows = readWindows(allowed_windows);
  if (windows === undefined || max_windows > windows.length) return undefined;
  if (notice !== undefined && notice !== null) {
    if (typeof notice !== 'string' || notice.length > MAX_NOTICE) return undefined;
  }
  return Object.freeze({
    propertyId: property_id,
    tradeCode: trade_code,
    urgency,
    maxWindows: max_windows,
    windows: Object.freeze(windows),
    timeZone: time_zone,
    notice: typeof notice === 'string' && notice.length > 0 ? notice : null,
  });
}

/** The chosen windows, in the order of their start, so the order of ticking never changes the key. */
export function sortedChoice(
  offer: BookingOffer,
  chosen: ReadonlySet<string>,
): readonly AllowedWindow[] {
  return offer.windows
    .filter((w) => chosen.has(windowId(w)))
    .slice()
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
}

export const windowId = (w: AllowedWindow): string => `${w.startsAt}|${w.endsAt}`;

/**
 * One submission's identity for the intent book: everything the create body carries, so a changed
 * trade, urgency, property, case or window set is a new submission with a new key.
 */
export function signatureOf(
  caseId: string,
  offer: Pick<BookingOffer, 'propertyId' | 'tradeCode' | 'urgency'>,
  windows: readonly AllowedWindow[],
): string {
  const sorted = windows.slice().sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return [
    caseId,
    offer.propertyId,
    offer.tradeCode,
    offer.urgency,
    sorted.map(windowId).join(','),
  ].join('|');
}
