/** Contract-shaped fixtures of the inbox reads (FIX-HO-017); `read.test.ts` holds them to the published schemas. */
export const N1 = '11111111-1111-4111-8111-111111111111';
export const N2 = '22222222-2222-4222-8222-222222222222';
export const N3 = '33333333-3333-4333-8333-333333333333';
export const REC = '44444444-4444-4444-8444-444444444444';
export const REQ = '55555555-5555-4555-8555-555555555555';
export const AT = '2030-03-01T15:30:00.000Z';

export function inboxItem(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    notification_type: 'WORK_COMPLETED',
    message_class: 'TRANSACTIONAL',
    topic: 'service_updates',
    related_record: { type: 'WORK_ORDER', id: REC },
    subject: 'Work completed',
    body: 'You have an update in Fixora.',
    created_at: AT,
    delivered_at: AT,
    read_at: null,
    version: 2,
    ...over,
  };
}

export function inboxPage(
  items: readonly Record<string, unknown>[],
  nextAfter: string | null = null,
): Record<string, unknown> {
  return { notifications: items, next_after: nextAfter };
}

export function readAnswer(id: string, version = 3): Record<string, unknown> {
  return { notification: { id, read_at: AT, version } };
}
