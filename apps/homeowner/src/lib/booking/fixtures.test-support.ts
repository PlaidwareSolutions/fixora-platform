/** A booking offer as the server would send it, with test text that is not any real wording. */
export const CASE = '11111111-1111-4111-8111-111111111111';
export const PROPERTY = '22222222-2222-4222-8222-222222222222';

export const W1 = { starts_at: '2030-03-01T15:00:00.000Z', ends_at: '2030-03-01T17:00:00.000Z' };
export const W2 = { starts_at: '2030-03-02T15:00:00.000Z', ends_at: '2030-03-02T17:00:00.000Z' };
export const W3 = { starts_at: '2030-03-03T15:00:00.000Z', ends_at: '2030-03-03T17:00:00.000Z' };

export function rawOffer(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    property_id: PROPERTY,
    trade_code: 'TEST_TRADE',
    urgency: 'STANDARD',
    max_windows: 2,
    allowed_windows: [W1, W2, W3],
    notice: 'SERVER COMMITMENT NOTICE',
    ...over,
  };
}

export const resultWith = (offer: unknown): Record<string, unknown> => ({
  label: 'PRELIMINARY',
  booking_offer: offer,
});

/** The item at an index, or a failure: tests do not assert non-null. */
export function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${String(index)}`);
  return item;
}
