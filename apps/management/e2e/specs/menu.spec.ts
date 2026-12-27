import { type Locator, expect } from '@playwright/test';

import { STAFF_ME, axe, signInWithEmailCode, stub, test } from '../fixtures';

/**
 * The Main menu of the shared workspace layout (`main-menu.tsx`, `workspace.css`): the side menu of a
 * wide window and the "Menu" button of a narrow one. Contractor, Operations and Management use the
 * same menu; it is proved here once.
 */

const ring = (link: Locator) =>
  link.evaluate((el) => {
    const style = getComputedStyle(el);
    return { ring: style.outlineColor, width: style.outlineWidth, fill: style.backgroundColor };
  });

const box = async (at: Locator) => {
  const found = await at.boundingBox();
  if (!found) throw new Error('not on the page');
  return found;
};

test('narrow: the menu opens from its button, Escape gives the focus back, another page and Back leave it closed', async ({
  page,
}) => {
  await stub(page, STAFF_ME);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/manage');
  await signInWithEmailCode(page);
  const button = page.getByRole('button', { name: 'Menu', exact: true });
  const menu = page.getByRole('navigation', { name: 'Main' });
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(menu).toBeHidden();

  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(menu).toBeVisible();
  await axe(page);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();

  await button.click();
  await menu.getByRole('link').nth(1).click();
  await expect(page).not.toHaveURL(/\/manage$/);
  await expect(menu).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/manage$/);
  await expect(menu).toBeHidden();
});

test('wide: every entry shows without a button, and the ring on the current one differs from its fill', async ({
  page,
}) => {
  await stub(page, STAFF_ME);
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeHidden();
  const current = page.getByRole('navigation', { name: 'Main' }).getByRole('link', {
    name: 'Management home',
  });
  await expect(current).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Tab');
  await current.focus();
  const seen = await ring(current);
  expect(parseFloat(seen.width)).toBeGreaterThan(0);
  expect(seen.ring).not.toBe(seen.fill);
  // the homeowner and technician apps mark their bottom bar links `dock`: here they are filled too
  await current.evaluate((el) => el.closest('li')?.classList.add('dock'));
  const docked = await ring(current);
  expect(docked.fill).toBe(seen.fill);
  expect(docked.ring).toBe(seen.ring);
});

test('320 px with text at 200%: the brand keeps its words whole, the button takes the next line', async ({
  page,
}) => {
  await stub(page, STAFF_ME);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/manage');
  await signInWithEmailCode(page);
  const brand = page.locator('header.shell .brand');
  const button = page.getByRole('button', { name: 'Menu', exact: true });
  await expect(button).toBeVisible();
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  const name = await box(brand);
  const menu = await box(button);
  expect(menu.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
  // two words, two lines at most
  expect(name.height).toBeLessThan(130);
  expect(menu.x + menu.width).toBeLessThanOrEqual(320);
  // the open menu holds its longest words too, whatever an entry is called
  await button.click();
  const entries = page.getByRole('navigation', { name: 'Main' }).getByRole('link');
  await entries.first().evaluate((el) => (el.textContent = 'Partnerintegrations'));
  for (const entry of await entries.all()) {
    const at = await box(entry);
    expect(at.x + at.width).toBeLessThanOrEqual(320);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('a button after a field stands clear of it', async ({ page }) => {
  await stub(page, STAFF_ME);
  await page.goto('/manage');
  const field = await box(page.locator('main form input').first());
  const go = await box(page.locator('main form input + button').first());
  expect(go.y - (field.y + field.height)).toBeGreaterThanOrEqual(15);
});

test('high contrast: a link drawn as a button keeps an edge', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await stub(page, STAFF_ME);
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeHidden();
  const edge = await page.evaluate(() => {
    const link = document.createElement('a');
    link.className = 'button';
    link.href = '/manage';
    link.textContent = 'Open';
    document.querySelector('main')?.append(link);
    const style = getComputedStyle(link);
    return { line: style.borderTopStyle, width: style.borderTopWidth };
  });
  expect(edge).toEqual({ line: 'solid', width: '1px' });
});
