import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

/**
 * FIX-HO-020 D-2: the agreed accessibility checks (A1 to A10) of the homeowner baseline, the
 * technician baseline's checks (FIX-TECH-019 D-2, `specs/tech-019-a11y-baseline.spec.ts`) lifted into
 * one module so the homeowner's two baseline specs share them. Only what these checks test is
 * claimed; a real screen reader, real touch, the browser's own text resize and the contrast of
 * transient states are the owner's manual pass (plan G-HO-020-1).
 */

export const PHONE = { width: 320, height: 640 } as const;
export const DESKTOP = { width: 1280, height: 800 } as const;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** A1: axe, WCAG 2.0 to 2.2 A and AA, every violation named with its rule and its first target. */
export async function axe(page: Page): Promise<string[]> {
  await expect(page).toHaveTitle(/\S/);
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  return results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
}

/** A2 to A6 (static half) and A10 in the page: problems found, as text (empty when it passes). */
export async function structural(page: Page, phone: boolean): Promise<string[]> {
  return page.evaluate((isPhone) => {
    const problems: string[] = [];
    const visible = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== 'hidden' &&
        style.display !== 'none'
      );
    };
    const describe = (el: Element): string =>
      `${el.tagName.toLowerCase()}${el.id === '' ? '' : `#${el.id}`}[${el.textContent.trim().slice(0, 30)}]`;
    // A2 reflow: no horizontal scroll at 320 CSS px (WCAG 1.4.10)
    if (isPhone && document.documentElement.scrollWidth > window.innerWidth) {
      problems.push(
        `A2 horizontal scroll: ${String(document.documentElement.scrollWidth)} > ${String(window.innerWidth)}`,
      );
    }
    // A3 touch targets (phone): stand-alone controls at least 44 x 44; a link inside a sentence is exempt
    if (isPhone) {
      const controls = document.querySelectorAll(
        'a[href], button, select, textarea, summary, input:not([type="radio"]):not([type="checkbox"]):not([type="hidden"])',
      );
      for (const el of controls) {
        if (!visible(el) || el.classList.contains('skip')) continue;
        if (el.tagName === 'A') {
          const parent = el.parentElement;
          const own = el.textContent.trim();
          const around = (parent?.textContent ?? '').trim();
          if (parent !== null && around !== own) {
            // inside a sentence (WCAG 2.5.8 inline exception): it flows with its words (G-HO-020-6)
            const alone = parent.childElementCount === 1 && ['P', 'LI'].includes(parent.tagName);
            if (alone && getComputedStyle(el).display !== 'inline')
              problems.push(`A3 a link in a sentence is drawn as a box ${describe(el)}`);
            continue;
          }
        }
        const rect = el.getBoundingClientRect();
        if (rect.height < 44 || rect.width < 44) {
          problems.push(
            `A3 target ${describe(el)} ${String(Math.round(rect.width))}x${String(Math.round(rect.height))}`,
          );
        }
      }
    }
    // A4 structure
    const h1 = [...document.querySelectorAll('h1')].filter(visible);
    if (h1.length !== 1) problems.push(`A4 h1 count ${String(h1.length)}`);
    let last = 0;
    for (const heading of document.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
      if (!visible(heading)) continue;
      const level = Number(heading.tagName.slice(1));
      if (last !== 0 && level > last + 1)
        problems.push(`A4 heading skips ${String(last)} to ${String(level)}: ${describe(heading)}`);
      last = level;
    }
    if (document.querySelectorAll('main').length !== 1) problems.push('A4 main count');
    const nav = document.querySelector('nav');
    if (nav === null || (nav.getAttribute('aria-label') ?? '') === '')
      problems.push('A4 nav without a name');
    if ((document.documentElement.getAttribute('lang') ?? '') === '') problems.push('A4 html lang');
    for (const summary of document.querySelectorAll('summary')) {
      const style = getComputedStyle(summary);
      if (style.display !== 'list-item' || style.listStyleType === 'none') {
        problems.push(
          `A4 summary without its disclosure marker: ${style.display} ${style.listStyleType}`,
        );
      }
    }
    // A5 labels: every visible control has an accessible name
    for (const el of document.querySelectorAll('input:not([type="hidden"]), select, textarea')) {
      if (!visible(el)) continue;
      const input = el as HTMLInputElement;
      const named =
        (input.labels !== null && input.labels.length > 0) ||
        (el.getAttribute('aria-label') ?? '') !== '' ||
        (el.getAttribute('aria-labelledby') ?? '') !== '';
      if (!named) problems.push(`A5 unnamed control ${describe(el)}`);
    }
    // A6 (static half): no positive tabindex
    for (const el of document.querySelectorAll('[tabindex]')) {
      if (Number(el.getAttribute('tabindex')) > 0)
        problems.push(`A6 positive tabindex ${describe(el)}`);
    }
    // A10 media alternatives
    for (const img of document.querySelectorAll('img')) {
      if (!img.hasAttribute('alt')) problems.push('A10 img without alt');
    }
    for (const video of document.querySelectorAll('video')) {
      if (
        video.querySelector('track[kind="captions"]') === null &&
        !video.hasAttribute('aria-hidden') &&
        video.getAttribute('data-live-preview') === null
      )
        problems.push('A10 video without captions track');
    }
    return problems;
  }, phone);
}

/** Moves the sequential focus to the top of the document, whatever a step focused. */
async function focusTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute('tabindex');
  });
}

/** A6 (keyboard): the skip link is the first Tab stop and lands past the header; every stop shows a ring. */
export async function keyboard(page: Page): Promise<string[]> {
  const problems: string[] = [];
  await focusTop(page);
  await page.keyboard.press('Tab');
  if (!(await page.locator('a.skip').evaluate((el) => el === document.activeElement)))
    problems.push('A6 the skip link is not the first Tab stop');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const past = await page.evaluate(() => {
    const el = document.activeElement;
    const tabbable = document.querySelector(
      'main a[href], main button:not([disabled]), main input:not([type="hidden"]), main select, main textarea, main summary, main [tabindex="0"], footer a[href], footer button',
    );
    // past the header: the first control of main (or the footer); when neither has one, focus
    // leaves the document and never returns to the header
    if (tabbable === null)
      return el === null || el === document.body || el.closest('header') === null;
    return el !== null && el.closest('header') === null && el.closest('main, footer') !== null;
  });
  if (!past) problems.push('A6 the skip link does not move past the header');
  await focusTop(page);
  for (let n = 0; n < 40; n += 1) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (el === null || el === document.body) return null;
      const style = getComputedStyle(el);
      // the outline only: a button of the theme carries a shadow all the time
      const ring = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
      return {
        ring,
        what: `${el.tagName.toLowerCase()}${el.id === '' ? '' : `#${el.id}`}[${el.getAttribute('type') ?? ''}${el.textContent.trim().slice(0, 30)}]`,
      };
    });
    if (stop === null) break;
    if (!stop.ring) problems.push(`A6 no visible focus on ${stop.what}`);
  }
  return problems;
}

/**
 * A7 and A8 after a submit with nothing (or something refused) entered: every invalid control (or
 * group) names a visible message through `aria-describedby`; the problem is announced (focus on an
 * invalid control or an error summary, or the message is in a live region).
 */
export async function errorAssociation(page: Page): Promise<string[]> {
  const invalid = page.locator('main [aria-invalid="true"]');
  await expect(invalid.first()).toBeVisible();
  return page.evaluate(() => {
    const found: string[] = [];
    const describedBy = (control: Element): string[] =>
      [control, control.closest('fieldset')]
        .flatMap((el) => (el?.getAttribute('aria-describedby') ?? '').split(/\s+/))
        .filter(Boolean);
    const controls = [...document.querySelectorAll('main [aria-invalid="true"]')];
    for (const control of controls) {
      const ids = describedBy(control);
      const messages = ids
        .map((id) => document.getElementById(id))
        .filter((el): el is HTMLElement => el !== null && el.getBoundingClientRect().height > 0);
      if (ids.length === 0) found.push(`A7 ${control.id}: no aria-describedby`);
      if (!messages.some((m) => m.textContent.trim().length > 0))
        found.push(`A7 ${control.id}: describes no visible message`);
    }
    const active = document.activeElement;
    const focused =
      active !== null &&
      (controls.some((c) => c === active || c.contains(active)) ||
        active.closest('[role="alert"], [data-error-summary], .error-summary') !== null);
    const live = controls.some((control) =>
      describedBy(control).some((id) => {
        const el = document.getElementById(id);
        return (el?.closest('[role="alert"], [role="status"], [aria-live]') ?? null) !== null;
      }),
    );
    if (!focused && !live) found.push('A8 the problem is neither focused nor in a live region');
    return found;
  });
}

/** A8: the screen's own live regions (the PWA notices, always present, do not count). */
export async function liveRegions(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      [
        ...document.querySelectorAll('main [role="status"], main [role="alert"], main [aria-live]'),
      ].filter((el) => el.closest('[data-pwa]') === null && el.id !== 'pwa-update-status').length,
  );
}

/** A9: under `prefers-reduced-motion: reduce` nothing computes a non-zero animation or transition. */
export async function moving(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('*')]
      .filter((el) => {
        const style = getComputedStyle(el);
        const durations = `${style.transitionDuration},${style.animationDuration}`.split(',');
        return durations.some((d) => parseFloat(d) > 0);
      })
      .map((el) => el.tagName.toLowerCase()),
  );
}

/** A9: the stylesheet holds the reduced-motion guard. */
export async function reducedMotionGuard(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    [...document.styleSheets].some((sheet) => {
      try {
        return [...sheet.cssRules].some(
          (rule) =>
            rule instanceof CSSMediaRule &&
            rule.conditionText.includes('prefers-reduced-motion: reduce'),
        );
      } catch {
        return false;
      }
    }),
  );
}

/** The reports of the development console sink (FIX-HO-001 AC-16), as parsed objects. */
export function collectReports(page: Page): Record<string, string>[] {
  const reports: Record<string, string>[] = [];
  page.on('console', (message) => {
    if (!message.text().startsWith('[fixora report]')) return;
    void (async () => {
      const [, value] = message.args();
      if (value === undefined) return;
      reports.push((await value.jsonValue()) as Record<string, string>);
    })();
  });
  return reports;
}
