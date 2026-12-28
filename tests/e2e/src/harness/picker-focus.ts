import { type Locator, expect } from '@playwright/test';

/**
 * Tabs through a date or time field, whose parts and picker button are stops of their own: at each
 * one the field shows the focus ring (WCAG 2.4.7). On the button the field does not match `:focus`.
 */
export async function expectPickerFocus(field: Locator): Promise<void> {
  await field.focus();
  const stops = new Set<string>();
  // a date and time field has the most: six parts and the button
  for (let press = 0; press < 10; press += 1) {
    const stop = await field.evaluate((el) => {
      if (document.activeElement !== el) return undefined;
      const { outlineStyle, outlineWidth } = getComputedStyle(el);
      const ring = outlineStyle !== 'none' && parseFloat(outlineWidth) > 0;
      return `${el.matches(':focus') ? 'part' : 'button'}: ${ring ? 'ring' : 'no ring'}`;
    });
    if (stop === undefined) break;
    stops.add(stop);
    await field.page().keyboard.press('Tab');
  }
  expect([...stops]).toEqual(['part: ring', 'button: ring']);
}
