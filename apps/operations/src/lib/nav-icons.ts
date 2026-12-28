/** The picture of each section, by its path (`data-icon` of the design system). Presentation only. */
export const NAV_ICON: Readonly<Record<string, string>> = Object.freeze({
  '/ops': 'home',
  '/ops/ai-review': 'spark',
  '/ops/credentials': 'badge',
  '/ops/dispatch': 'route',
  '/ops/exceptions': 'alert',
  '/ops/search': 'search',
  '/ops/claims': 'file',
  '/ops/complaints': 'message',
  '/ops/incidents': 'siren',
  '/ops/payments': 'wallet',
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
