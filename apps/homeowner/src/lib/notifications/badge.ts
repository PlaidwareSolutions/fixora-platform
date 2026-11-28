/**
 * The header badge's words (FIX-HO-017 D-7): the server's unread count when it is above zero, and
 * nothing at all when the count is zero, unknown or could not be read (never a remembered or guessed
 * number).
 */
export interface BadgeView {
  /** The number shown beside the link, or null for none. */
  readonly shown: string | null;
  /** The link's accessible name. */
  readonly label: string;
}

export function badgeView(count: number | undefined): BadgeView {
  if (count === undefined || !Number.isSafeInteger(count) || count <= 0) {
    return { shown: null, label: 'Notifications' };
  }
  return { shown: String(count), label: `Notifications, ${String(count)} unread` };
}
