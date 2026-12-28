import { readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/** FIX-HO-020 (plan G-HO-020-1): the person's screen-reader pass covers every page, and only real ones. */
const APP = fileURLToPath(new URL('.', import.meta.url));
const RUNBOOK = new URL(
  '../../../../docs/runbooks/homeowner-screen-reader-check.md',
  import.meta.url,
);

const pages = readdirSync(APP, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.split(sep).at(-1) === 'page.tsx')
  .map((file) => {
    const dir = relative('.', dirname(file)).split(sep).join('/');
    return dir === '' ? '/' : `/${dir}`;
  });

describe('the homeowner screen-reader runbook', () => {
  it('names every page of the app, and no page that is gone', () => {
    const named = [...readFileSync(RUNBOOK, 'utf8').matchAll(/`(\/[^`\s]*)`/g)].map((m) => m[1]);
    expect(pages.length).toBeGreaterThan(40);
    expect([...new Set(named)].sort()).toEqual([...pages].sort());
  });
});
