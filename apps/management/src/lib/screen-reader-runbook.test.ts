import { readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/** FIX-MGMT-015 (section 22 item 7): the person's screen-reader pass covers every page, and only real ones. */
const APP = fileURLToPath(new URL('../app/', import.meta.url));
const RUNBOOK = new URL('../../../../docs/runbooks/staff-screen-reader-check.md', import.meta.url);

const pages = readdirSync(APP, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.split(sep).at(-1) === 'page.tsx')
  .map((file) => `/${relative('.', dirname(file)).split(sep).join('/')}`)
  // the bare address only leads on to the home
  .filter((page) => page !== '/');

describe('the staff screen-reader runbook', () => {
  it('names every page of this app, and no page that is gone', () => {
    const named = [...readFileSync(RUNBOOK, 'utf8').matchAll(/`(\/manage(?:\/[^`\s]*)?)`/g)].map(
      (m) => m[1],
    );
    expect(pages.length).toBeGreaterThan(12);
    expect([...new Set(named)].sort()).toEqual([...pages].sort());
  });
});
