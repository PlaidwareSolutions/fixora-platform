import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FIRST_TASK_EVENTS, createReporter } from '../reporting';
import {
  CRITICAL_PAGES,
  NON_CRITICAL_PAGES,
  isCriticalPath,
  normalisePattern,
  observeFirstTask,
} from './critical';

/** FIX-HO-018 test matrix T-CR-*: critical workflows and the first task. */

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

describe('the page classification (review m7)', () => {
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
  it('holds capture and upload and every page that keeps typed work in memory (T-CR-1)', () => {
    for (const path of [
      '/diagnose/capture',
      '/diagnose/capture/',
      '/diagnose/intake',
      '/diagnose/book',
      '/property/onboard',
      '/property/onboard/equipment',
      '/sign-in',
      '/sign-up',
      '/forgot-password',
      '/reset-password',
      '/account/pending',
      '/account/passkeys',
      '/account/privacy',
      '/auth/callback',
      '/onboarding/terms',
      '/onboarding/household',
      '/households/2b8f7a4e-0000-4000-8000-000000000001',
    ]) {
      expect(isCriticalPath(path), path).toBe(true);
    }
  });

  it('does not hold the calm pages where an update or install may be offered', () => {
    for (const path of [
      '/',
      '/home',
      '/property',
      '/property/equipment',
      '/property/equipment/abc',
      '/diagnose',
      '/diagnose/status',
      '/diagnose/result',
      '/diagnose/request',
      '/property/onboard/done',
      '/support',
      '/waitlist',
      '/diagnose/captureX',
      '/households',
      '/households/a/b',
    ]) {
      expect(isCriticalPath(path), path).toBe(false);
    }
  });
});

describe('observeFirstTask', () => {
  it('passes every report through and signals only the three server-confirmed first tasks (T-CR-3)', () => {
    const sent: string[] = [];
    let tasks = 0;
    const reporter = observeFirstTask(
      createReporter((report) => sent.push(report.name)),
      () => {
        tasks += 1;
      },
    );
    for (const name of [
      'sign_in_completed',
      'property_onboarding_started',
      'upload_started',
      'booking_offer_viewed',
    ]) {
      reporter.report({ kind: 'funnel', name, route: '/x' });
    }
    expect(tasks).toBe(0);
    reporter.report({ kind: 'error', name: FIRST_TASK_EVENTS.diagnosisSent, route: '/x' });
    expect(tasks).toBe(0);
    for (const name of Object.values(FIRST_TASK_EVENTS)) {
      reporter.report({ kind: 'funnel', name, route: '/x' });
    }
    expect(tasks).toBe(3);
    // FIX-HO-020 D-3: the strict reporter drops the first-task name reported with the wrong kind
    expect(sent).toHaveLength(7);
  });
});
