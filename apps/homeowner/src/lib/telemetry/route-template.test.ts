import { readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

import { ROUTE_TEMPLATES, UNMATCHED_ROUTE, routeTemplate } from './route-template';

const APP = resolve(import.meta.dirname, '../../app');

function pages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return pages(full);
    if (entry.name !== 'page.tsx') return [];
    const route = relative(APP, dir).split(sep).filter(Boolean).join('/');
    return [`/${route}`];
  });
}

const ID = '0d0d0d0d-0000-4000-8000-00000000abcd';

describe('FIX-HO-020 D-4: the route of a report is its page template', () => {
  it('T-RT-0 one template per page.tsx under src/app, both ways', () => {
    expect([...ROUTE_TEMPLATES].sort()).toEqual(pages(APP).sort());
  });

  it('T-RT-1 a path holding an id becomes its template; a template stays itself', () => {
    expect(routeTemplate(`/service/${ID}/scope-change`)).toBe('/service/[requestId]/scope-change');
    expect(routeTemplate(`/service/${ID}/complete/`)).toBe('/service/[requestId]/complete');
    expect(routeTemplate(`/households/${ID}`)).toBe('/households/[householdId]');
    expect(routeTemplate(`/property/equipment/${ID}`)).toBe('/property/equipment/[equipmentId]');
    expect(routeTemplate('/property/equipment')).toBe('/property/equipment');
    expect(routeTemplate('/')).toBe('/');
    for (const template of ROUTE_TEMPLATES) expect(routeTemplate(template)).toBe(template);
  });

  it('T-RT-2 a path of no page is `unmatched`; a value that is not a path is refused', () => {
    expect(routeTemplate('/service')).toBe(UNMATCHED_ROUTE);
    expect(routeTemplate(`/service/${ID}`)).toBe(UNMATCHED_ROUTE);
    expect(routeTemplate('/12 Elm Street')).toBeUndefined();
    expect(routeTemplate('/property?property=x')).toBeUndefined();
    expect(routeTemplate('/history#top')).toBeUndefined();
    expect(routeTemplate('person@example.test')).toBeUndefined();
    expect(routeTemplate('')).toBeUndefined();
  });
});
