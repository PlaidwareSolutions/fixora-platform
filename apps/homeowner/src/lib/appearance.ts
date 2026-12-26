/**
 * The appearance of this device (mobile design, `account.dart`): the system's, light or dark. Kept in
 * a first-party cookie that holds one of two words, so the server can draw the first frame in it. An
 * unknown value is the system's. It is never read for anything but the colours.
 */
export const APPEARANCES = ['system', 'light', 'dark'] as const;
export type Appearance = (typeof APPEARANCES)[number];

export const APPEARANCE_COOKIE = 'fixora.homeowner.theme';
const YEAR_SECONDS = 31_536_000;

export function parseAppearance(value: string | undefined): Appearance {
  return value === 'light' || value === 'dark' ? value : 'system';
}

/** The appearance in a `document.cookie` string. */
export function appearanceOf(cookies: string): Appearance {
  const held = cookies
    .split('; ')
    .find((one) => one.startsWith(`${APPEARANCE_COOKIE}=`))
    ?.slice(APPEARANCE_COOKIE.length + 1);
  return parseAppearance(held);
}

/** The cookie to write; `system` removes it, because following the device needs no memory. */
export function appearanceCookie(value: Appearance, secure: boolean): string {
  const kept =
    value === 'system' ? 'system; Max-Age=0' : `${value}; Max-Age=${String(YEAR_SECONDS)}`;
  return `${APPEARANCE_COOKIE}=${kept}; Path=/; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** Remembers the choice on this device and shows it at once. */
export function chooseAppearance(
  value: Appearance,
  page: Pick<Document, 'cookie' | 'documentElement'>,
  secure: boolean,
): void {
  if (value === 'system') delete page.documentElement.dataset.theme;
  else page.documentElement.dataset.theme = value;
  page.cookie = appearanceCookie(value, secure);
}
