/** The picture of each section, by its path (`data-icon` of the design system). Presentation only. */
export const NAV_ICON: Readonly<Record<string, string>> = Object.freeze({
  '/manage': 'home',
  '/manage/markets': 'map',
  '/manage/policies': 'rules',
  '/manage/trades': 'tools',
  '/manage/pricing': 'wallet',
  '/manage/config': 'message',
  '/manage/partners': 'link',
  '/manage/flags': 'flag',
  '/manage/ai': 'spark',
  '/manage/campaigns': 'megaphone',
  '/manage/analytics': 'chart',
  '/manage/access': 'lock',
  '/manage/audit': 'history',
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
