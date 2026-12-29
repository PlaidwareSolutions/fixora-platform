import type { CDPSession, Page } from '@playwright/test';

/**
 * FIX-HO-020 A11: the contrast of a control while it is pointed at, pressed and focused, in the light
 * and the dark look. Axe reads a page at rest and gives no answer where the background is a gradient,
 * which is most of this app, so this check measures the drawn pixels: the words of each kind of control
 * against what is painted behind them (WCAG 1.4.3: 4.5 to 1, or 3 to 1 for large words), and the focus
 * ring against the same place without the ring (WCAG 1.4.11: 3 to 1). A browser cannot prove how a
 * phone's own screen shows it; that stays with the person's pass (plan G-HO-020-1).
 *
 * Used at phone width on the homeowner screens only. Wide screens and the technician, contractor and
 * staff apps are not measured (`docs/implementation/FIX-HO-020-plan.md` section 8.3).
 */
const CONTROLS =
  'a[href]:not(.skip), button:not([disabled]), summary, input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])';
const MARK = 'data-a11y-contrast';

export type Look = 'light' | 'dark';

interface Clip {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
interface Words {
  readonly color: string;
  readonly large: boolean;
  readonly rects: readonly Clip[];
}
interface Points {
  readonly clip: Clip;
  /** For every side of the ring in view, the points on its middle line and one pixel to each side. */
  readonly sides: readonly (readonly { readonly x: number; readonly y: number }[])[];
}

interface Kind {
  /** What makes a control look different: element, classes, colours and size of words. */
  readonly key: string;
  readonly what: string;
}

/** One control of every kind on the page, or, for a given kind, the first one of it, marked `index`. */
async function kindsOf(page: Page, wanted?: { key: string; index: number }): Promise<Kind[]> {
  return page.evaluate(
    ([selector, mark, one]) => {
      const kinds = new Map<string, string>();
      for (const old of document.querySelectorAll(`[${mark}]`)) old.removeAttribute(mark);
      for (const el of document.querySelectorAll(selector)) {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (rect.width < 2 || rect.height < 2 || style.visibility === 'hidden') continue;
        const key = [
          el.tagName,
          el.className,
          el.getAttribute('type'),
          style.color,
          style.backgroundImage,
          style.backgroundColor,
          style.fontSize,
          el.parentElement?.className,
          el.closest('header, nav, footer, [class]')?.className,
        ].join('|');
        if (kinds.has(key)) continue;
        if (one?.key === key) el.setAttribute(mark, String(one.index));
        kinds.set(
          key,
          `${el.tagName.toLowerCase()}${el.id === '' ? '' : `#${el.id}`}[${el.textContent.trim().slice(0, 30)}]`,
        );
      }
      return [...kinds].map(([key, what]) => ({ key, what }));
    },
    [CONTROLS, MARK, wanted] as const,
  );
}

/**
 * Marks a control of the kind and puts it in the middle of the window. Tried again while the page
 * settles: a part that arrives late moves the rest, or is drawn as a new element without the mark.
 */
async function bringIntoView(
  page: Page,
  target: string,
  kind: { key: string; index: number },
): Promise<boolean> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await kindsOf(page, kind);
    if (await inTheMiddle(page, target)) return true;
    await page.waitForTimeout(200);
  }
  return false;
}

/** Puts the control in the middle of the window; false when something else covers it there. */
async function inTheMiddle(page: Page, target: string): Promise<boolean> {
  return page.evaluate((selector) => {
    const el = document.querySelector(selector);
    if (el === null) return false;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = el.getBoundingClientRect();
    const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return top !== null && (el.contains(top) || top.contains(el));
  }, target);
}

/** The words the control draws: their colour, whether they are large, and where they stand. */
async function wordsOf(page: Page, target: string): Promise<Words[]> {
  return page.evaluate((selector) => {
    const el = document.querySelector(selector);
    if (el === null) return [];
    const box = (rect: DOMRect) => ({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    });
    const inView = (rect: DOMRect) =>
      rect.width > 3 &&
      rect.height > 3 &&
      rect.x >= 0 &&
      rect.y >= 0 &&
      rect.right <= window.innerWidth &&
      rect.bottom <= window.innerHeight;
    const describe = (style: CSSStyleDeclaration, rects: DOMRect[]) => {
      const size = parseFloat(style.fontSize);
      return {
        color: style.color,
        large: size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700),
        rects: rects.filter(inView).map(box),
      };
    };
    const found = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent === null || (node.textContent ?? '').trim() === '') continue;
      const style = getComputedStyle(parent);
      // words for a screen reader only are not drawn
      if (style.position === 'absolute' && parent.getBoundingClientRect().width < 3) continue;
      if (parent.closest('option') !== null) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      found.push(describe(style, [...range.getClientRects()]));
    }
    return found.filter((words) => words.rects.length > 0);
  }, target);
}

async function hideWords(page: Page, target: string, hidden: boolean): Promise<void> {
  await page.evaluate(
    ([selector, on]) => {
      const el = document.querySelector(selector);
      if (el === null) return;
      for (const part of [el, ...el.querySelectorAll('*')]) {
        if (!(part instanceof HTMLElement)) continue;
        for (const [name, value] of [
          ['-webkit-text-fill-color', 'transparent'],
          ['text-decoration-line', 'none'],
        ] as const) {
          if (on) part.style.setProperty(name, value, 'important');
          else part.style.removeProperty(name);
        }
      }
    },
    [target, hidden] as const,
  );
}

/** The lowest contrast of a colour against the drawn pixels of the rectangles. */
async function contrastAgainst(page: Page, words: Words): Promise<number> {
  let lowest = Infinity;
  for (const clip of words.rects) {
    const shot = (await page.screenshot({ clip })).toString('base64');
    const found = await page.evaluate(
      async ([image, color]) => {
        const bytes = Uint8Array.from(atob(image), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d');
        if (context === null) throw new Error('no canvas');
        const light = (r: number, g: number, b: number): number => {
          const part = (v: number) =>
            v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
          return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
        };
        context.drawImage(bitmap, 0, 0);
        const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
        context.fillStyle = color;
        let low = Infinity;
        // a grid of the pixels is enough: the backgrounds are washes, not patterns
        for (let i = 0; i + 3 < data.length; i += 4 * 3) {
          const [r = 0, g = 0, b = 0] = data.subarray(i, i + 3);
          // a see-through colour is drawn over what is there
          context.fillStyle = `rgb(${String(r)} ${String(g)} ${String(b)})`;
          context.fillRect(0, 0, 1, 1);
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const [wr = 0, wg = 0, wb = 0] = context.getImageData(0, 0, 1, 1).data;
          const [one, two] = [light(wr, wg, wb), light(r, g, b)];
          low = Math.min(low, (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05));
          if (i > 4 * 3 * 400) i += 4 * 40;
        }
        return low;
      },
      [shot, words.color] as const,
    );
    lowest = Math.min(lowest, found);
  }
  return lowest;
}

/** Focuses the control as the keyboard does and says where its ring is drawn; undefined without one. */
async function ringOf(page: Page, target: string): Promise<Points | undefined> {
  return page.evaluate((selector) => {
    const el = document.querySelector<HTMLElement>(selector);
    if (el === null) return undefined;
    el.focus({ preventScroll: true });
    // the ring may be on the label that draws a hidden control
    let holder: Element | null = el;
    const outline = (part: Element) => {
      const style = getComputedStyle(part);
      return style.outlineStyle === 'none' ? 0 : parseFloat(style.outlineWidth);
    };
    while (holder !== null && outline(holder) === 0) holder = holder.parentElement;
    if (holder === null) return undefined;
    const style = getComputedStyle(holder);
    const away = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth) / 2;
    const [rect] = holder.getClientRects();
    if (rect === undefined) return undefined;
    const line = {
      left: rect.x - away,
      right: rect.right + away,
      top: rect.y - away,
      bottom: rect.bottom + away,
    };
    const across = [0.35, 0.5, 0.65].map((at) => rect.x + rect.width * at);
    const down = [0.35, 0.5, 0.65].map((at) => rect.y + rect.height * at);
    const sides = [
      across.map((x) => ({ x, y: line.top })),
      across.map((x) => ({ x, y: line.bottom })),
      down.map((y) => ({ x: line.left, y })),
      down.map((y) => ({ x: line.right, y })),
    ].filter((side) =>
      side.every(
        (p) => p.x >= 2 && p.y >= 2 && p.x < window.innerWidth - 2 && p.y < window.innerHeight - 2,
      ),
    );
    return { clip: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }, sides };
  }, target);
}

/** For every side of the ring, the contrast of the ring with the same place before the focus. */
async function ringContrast(
  page: Page,
  points: Points,
  before: string,
  after: string,
): Promise<number[]> {
  return page.evaluate(
    async ([sides, ...images]) => {
      const [was, is] = await Promise.all(
        images.map(async (image) => {
          const bytes = Uint8Array.from(atob(image), (c) => c.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
          if (context === null) throw new Error('no canvas');
          context.drawImage(bitmap, 0, 0);
          return context;
        }),
      );
      if (was === undefined || is === undefined) throw new Error('two pictures expected');
      const light = (context: OffscreenCanvasRenderingContext2D, x: number, y: number): number => {
        const [r = 0, g = 0, b = 0] = context.getImageData(Math.round(x), Math.round(y), 1, 1).data;
        const part = (v: number) =>
          v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
        return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
      };
      const contrast = (x: number, y: number): number => {
        const [one, two] = [light(was, x, y), light(is, x, y)];
        return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
      };
      return sides.map((side) =>
        Math.min(
          ...side.map(({ x, y }) =>
            Math.max(
              contrast(x, y),
              contrast(x - 1, y - 1),
              contrast(x, y - 1),
              contrast(x - 1, y),
            ),
          ),
        ),
      );
    },
    [points.sides, before, after] as const,
  );
}

async function force(cdp: CDPSession, target: string, states: readonly string[]): Promise<void> {
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: target,
  });
  await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [...states] });
}

/** A11: the problems found on the page as it stands, in one look (empty when it passes). */
export async function transientContrast(page: Page, look: Look): Promise<string[]> {
  await page.evaluate((chosen) => {
    document.documentElement.setAttribute('data-theme', chosen);
  }, look);
  const problems: string[] = [];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const kinds = await kindsOf(page);
  if (kinds.length === 0) problems.push('A11 no control found to check');
  await page.keyboard.press('Shift'); // the last thing used is the keyboard: focus shows its ring
  for (const [index, { key, what }] of kinds.entries()) {
    const target = `[${MARK}="${String(index)}"]`;
    if (!(await bringIntoView(page, target, { key, index }))) {
      problems.push(`A11 ${what} is covered or gone and could not be checked`);
      continue;
    }
    for (const [state, forced] of [
      ['pointed at', ['hover']],
      ['pressed', ['hover', 'active']],
    ] as const) {
      await force(cdp, target, forced);
      const words = await wordsOf(page, target);
      await hideWords(page, target, true);
      for (const one of words) {
        const ratio = await contrastAgainst(page, one);
        if (ratio < (one.large ? 3 : 4.5))
          problems.push(`A11 ${what} ${state}: words ${ratio.toFixed(2)} to 1`);
      }
      await hideWords(page, target, false);
    }
    await force(cdp, target, []);
    const before = (await page.screenshot()).toString('base64');
    const ring = await ringOf(page, target);
    if (ring === undefined || ring.sides.length === 0) {
      problems.push(`A11 ${what} focused: no ring in view`);
      continue;
    }
    const after = (await page.screenshot()).toString('base64');
    // one side may be crossed by something drawn there (the round button of the bottom bar)
    const sides = await ringContrast(page, ring, before, after);
    const clear = sides.filter((ratio) => ratio >= 3).length;
    if (clear === 0 || clear < sides.length - 1)
      problems.push(
        `A11 ${what} focused: ring ${sides.map((ratio) => ratio.toFixed(2)).join(', ')} to 1`,
      );
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
  }
  await cdp.detach();
  return problems;
}
