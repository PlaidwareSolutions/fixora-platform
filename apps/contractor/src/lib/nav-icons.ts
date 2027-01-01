/** The picture of each section, by its path (`data-icon` of the design system). Presentation only. */
export const NAV_ICON: Readonly<Record<string, string>> = Object.freeze({
  '/dashboard': 'home',
  '/technicians': 'team',
  '/availability': 'calendar',
  '/profile': 'building',
  '/service-zones': 'pin',
  '/credentials': 'badge',
  '/insurance': 'shield',
  '/team': 'key',
  '/jobs': 'briefcase',
  '/payouts': 'wallet',
  '/notifications': 'bell',
  '/support': 'message',
});

/** Which menu entry the open page belongs to: the page itself, or the section it lies in. */
export function currentEntry(
  path: string | null,
  entry: string,
  home: string,
): 'page' | 'true' | undefined {
  if (path === entry) return 'page';
  return entry !== home && path?.startsWith(`${entry}/`) === true ? 'true' : undefined;
}
