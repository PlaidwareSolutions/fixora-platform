import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ROUTE_TEMPLATES, UNMATCHED_ROUTE, routeTemplate } from './route-template';

/** FIX-TECH-019 D-4: the route of a report is its page template. */

const APP = join(__dirname, '../../app');

function pages(directory: string = APP): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...pages(path));
    else if (entry.name === 'page.tsx') {
      found.push(`/${relative(APP, directory).split(sep).filter(Boolean).join('/')}`);
    }
  }
  return found.sort();
}

const JOB = '2b8f7a4e-0000-4000-8000-000000000001';

describe('the route templates (T-RT-*)', () => {
  it('hold exactly the pages under src/app, by their own segment names (T-RT-0)', () => {
    expect([...ROUTE_TEMPLATES].sort()).toEqual(pages());
  });

  it('template every real path of a page, with or without a trailing slash (T-RT-1)', () => {
    expect(routeTemplate(`/jobs/${JOB}/findings`)).toBe('/jobs/[requestId]/findings');
    expect(routeTemplate(`/jobs/${JOB}/scope-change/`)).toBe('/jobs/[requestId]/scope-change');
    expect(routeTemplate(`/jobs/${JOB}/scope`)).toBe('/jobs/[requestId]/scope');
    expect(routeTemplate(`/schedule/${JOB}`)).toBe('/schedule/[appointmentId]');
    expect(routeTemplate(`/offers/${JOB}`)).toBe('/offers/[offerId]');
    expect(routeTemplate('/')).toBe('/');
    expect(routeTemplate('/sync')).toBe('/sync');
    for (const template of ROUTE_TEMPLATES) expect(routeTemplate(template)).toBe(template);
  });

  it('name a path of no page "unmatched", and refuse what is not a path (T-RT-2)', () => {
    expect(routeTemplate(`/jobs/${JOB}`)).toBe(UNMATCHED_ROUTE);
    expect(routeTemplate(`/jobs/${JOB}/findings/extra`)).toBe(UNMATCHED_ROUTE);
    expect(routeTemplate('/admin')).toBe(UNMATCHED_ROUTE);
    for (const bad of [
      '',
      'jobs',
      'person@example.test',
      '/jobs?id=1',
      '/jobs#x',
      '/a b',
      'https://example.test/jobs',
      `/${'a'.repeat(400)}`,
    ]) {
      expect(routeTemplate(bad), bad).toBeUndefined();
    }
  });
});
