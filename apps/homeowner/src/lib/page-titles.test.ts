import { describe, expect, it } from 'vitest';

import { pageTitle } from './page-titles';
import { ROUTE_TEMPLATES } from './telemetry/route-template';

const ID = '0b2256bd-0494-40bb-a3f4-86ec5fddf4e4';
const addressOf = (template: string): string => template.replace(/\[[A-Za-z]+\]/g, ID);

describe('the browser title of a page (WCAG 2.4.2)', () => {
  it('every page but the entry has a title of its own, with no identifier in it', () => {
    const titles = ROUTE_TEMPLATES.map((template) => pageTitle(addressOf(template)));
    expect(titles.filter((title) => title === 'Fixora')).toHaveLength(1);
    for (const title of titles) expect(title).not.toMatch(/[0-9a-f]{8}-|\[|Page not found/);
    // the way back from the provider is part of signing in; every other title is there once
    expect(new Set(titles).size).toBe(titles.length - 1);
  });

  it('names the page first, and says that an address no page has is not found', () => {
    expect(pageTitle('/calendar')).toBe('Your calendar - Fixora');
    expect(pageTitle(`/service/${ID}/payment`)).toBe('Payment - Fixora');
    expect(pageTitle('/')).toBe('Fixora');
    expect(pageTitle('/nope')).toBe('Page not found - Fixora');
    expect(pageTitle('/toString')).toBe('Page not found - Fixora');
  });
});
