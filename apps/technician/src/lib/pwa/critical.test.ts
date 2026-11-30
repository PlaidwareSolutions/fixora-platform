import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CRITICAL_PAGES, NON_CRITICAL_PAGES, isCriticalPath, normalisePattern } from './critical';

/** FIX-TECH-015 D6 (the FIX-HO-018 T-CR-* tests): the critical workflows, every page classified. */

const APP = join(__dirname, '../../app');

/** Every `page.tsx` under `src/app`, as its route pattern (`[x]` segments become `*`). */
function pages(directory: string = APP): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...pages(path));
    else if (entry.name === 'page.tsx') {
      const route = relative(APP, directory).split(sep).filter(Boolean).join('/');
      found.push(normalisePattern(`/${route}`));
    }
  }
  return found.sort();
}

describe('the page classification (FIX-HO-018 review m7)', () => {
  it('classifies every page under src/app exactly once, critical or not, each with a reason (T-CR-0)', () => {
    const critical = Object.keys(CRITICAL_PAGES).map(normalisePattern);
    const calm = Object.keys(NON_CRITICAL_PAGES).map(normalisePattern);
    expect(critical.filter((pattern) => calm.includes(pattern))).toEqual([]);
    const classified = [...critical, ...calm].sort();
    // a new page must be added to one list; a removed page must leave its list
    expect(pages()).toEqual(classified);
    for (const reason of [...Object.values(CRITICAL_PAGES), ...Object.values(NON_CRITICAL_PAGES)]) {
      expect(reason.length).toBeGreaterThan(3);
    }
  });
});

describe('isCriticalPath', () => {
  const job = '2b8f7a4e-0000-4000-8000-000000000001';
  it('holds every page that keeps typed work, photos, a confirmation or a ceremony in memory (T-CR-1)', () => {
    for (const path of [
      '/sign-in',
      '/organization-invitations/accept',
      '/home',
      '/availability',
      `/schedule/${job}`,
      `/offers/${job}`,
      `/jobs/${job}/findings`,
      `/jobs/${job}/findings/`,
      `/jobs/${job}/scope`,
      `/jobs/${job}/scope-change`,
      `/jobs/${job}/evidence`,
      `/jobs/${job}/parts`,
      `/jobs/${job}/complete`,
      `/jobs/${job}/visit-time`,
    ]) {
      expect(isCriticalPath(path), path).toBe(true);
    }
  });

  it('does not hold the calm pages where an update may be offered', () => {
    for (const path of [
      '/',
      '/offers',
      '/jobs',
      '/schedule',
      '/credentials',
      `/jobs/${job}/brief`,
      `/jobs/${job}`,
      `/jobs/${job}/findingsX`,
      '/homeX',
      `/schedule/${job}/x`,
    ]) {
      expect(isCriticalPath(path), path).toBe(false);
    }
  });
});
