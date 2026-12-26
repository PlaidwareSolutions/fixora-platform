import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

/** The dark values stand twice in each sheet: for a dark device and for a person who chose dark. */
const tokens = (css: string, start: string): readonly string[] => {
  const from = css.indexOf(start);
  expect(from, start).toBeGreaterThan(-1);
  return [...css.slice(from, css.indexOf('}', from)).matchAll(/--[\w-]+:[^;]+;/g)].map(([one]) =>
    one.replace(/\s+/g, ' '),
  );
};

describe('chosen dark and the device dark', () => {
  it.each([
    ['the shared theme', '../../../../packages/design-system/theme.css', 20],
    ['the phone sheet', './phone.css', 5],
  ])('are the same colours in %s', (_, file, count) => {
    const css = readFileSync(new URL(file, import.meta.url), 'utf8');
    const device = tokens(css, ":root:not([data-theme='light']) {");
    expect(device).toHaveLength(count);
    expect(tokens(css, ":root[data-theme='dark'] {")).toEqual(device);
  });
});
