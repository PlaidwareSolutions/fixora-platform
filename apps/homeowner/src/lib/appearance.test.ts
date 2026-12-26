import { describe, expect, it } from 'vitest';

import {
  APPEARANCE_COOKIE,
  appearanceCookie,
  appearanceOf,
  chooseAppearance,
  parseAppearance,
} from './appearance';

describe('the appearance of this device', () => {
  it('knows two words; anything else follows the device', () => {
    expect(
      ['light', 'dark', 'system', 'DARK', '"><script>', '', undefined].map(parseAppearance),
    ).toEqual(['light', 'dark', 'system', 'system', 'system', 'system', 'system']);
  });

  it('is read from among other cookies, by its whole name', () => {
    expect(appearanceOf(`a=1; ${APPEARANCE_COOKIE}=dark; b=light`)).toBe('dark');
    expect(appearanceOf(`x${APPEARANCE_COOKIE}=dark`)).toBe('system');
    expect(appearanceOf('')).toBe('system');
  });

  it('is kept for a year on this origin only, and removed for the system choice', () => {
    expect(appearanceCookie('dark', true)).toBe(
      `${APPEARANCE_COOKIE}=dark; Max-Age=31536000; Path=/; SameSite=Lax; Secure`,
    );
    expect(appearanceCookie('system', false)).toContain('Max-Age=0');
  });

  it('shows the choice at once', () => {
    const page = { cookie: '', documentElement: { dataset: {} as DOMStringMap } };
    const chosen = (value: 'dark' | 'system'): string | undefined => {
      chooseAppearance(value, page as unknown as Document, false);
      return page.documentElement.dataset.theme;
    };
    expect(chosen('dark')).toBe('dark');
    expect(page.cookie).toContain('=dark;');
    expect(chosen('system')).toBeUndefined();
  });
});
