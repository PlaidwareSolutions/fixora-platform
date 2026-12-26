import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { OfferView } from '../lib/offers';
import { OfferCard } from './job-offers';

const NOW = Date.parse('2026-11-20T12:00:00Z');
const row = (over: Partial<OfferView> = {}): OfferView => ({
  id: 'o1',
  state: 'OFFERED',
  expiresAt: '2026-11-20T13:52:00Z',
  tradeCode: 'ELECTRICAL_GENERAL',
  postalCode: '77406',
  windows: [{ startsAt: '2026-11-22T15:00:00Z', endsAt: '2026-11-22T19:00:00Z' }],
  ...over,
});

describe('OfferCard (FIX-TECH-002)', () => {
  it('an open offer shows trade, area, the server expiry and the time left, and no action', () => {
    const html = renderToStaticMarkup(<OfferCard offer={row()} nowMs={NOW} />);
    expect(html).toContain('Electrical general');
    expect(html).toContain('77406');
    expect(html).toContain('dateTime="2026-11-20T13:52:00Z"');
    expect(html).toContain('1 h 52 min left');
    expect(html).toContain('data-phase="open"');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<a ');
  });
  it('an offer past its instant is expired, inert and counts nothing down', () => {
    const html = renderToStaticMarkup(
      <OfferCard offer={row({ expiresAt: '2026-11-20T11:00:00Z' })} nowMs={NOW} />,
    );
    expect(html).toContain('data-phase="expired"');
    expect(html).toContain('Expired');
    expect(html).toContain('cannot be acted on');
    expect(html).not.toContain('offer-remaining');
    expect(html).not.toContain('<button');
  });
  it('a row the server closed reads its closed state and has no action', () => {
    const html = renderToStaticMarkup(
      <OfferCard offer={row()} nowMs={NOW} closedState="WITHDRAWN" />,
    );
    expect(html).toContain('data-phase="closed"');
    expect(html).toContain('Withdrawn');
    expect(html).not.toContain('<button');
    const unknown = renderToStaticMarkup(<OfferCard offer={row()} nowMs={NOW} closedState="" />);
    expect(unknown).toContain('No longer open.');
  });
  it('an open row with a null or unparseable expiry says the expiry is unknown', () => {
    for (const expiresAt of [null, 'garbage']) {
      const html = renderToStaticMarkup(<OfferCard offer={row({ expiresAt })} nowMs={NOW} />);
      expect(html).toContain('Expiry unknown');
      expect(html).not.toContain('offer-remaining');
      expect(html).not.toContain('garbage');
      expect(html).not.toContain('<button');
    }
  });
  it('renders no address, price, distance or earnings label', () => {
    const html = renderToStaticMarkup(<OfferCard offer={row()} nowMs={NOW} />);
    expect(html).not.toMatch(/street|address|\$|price|earn|distance|miles/i);
  });
});

describe('an offered window in words', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  it('names its day once only when both ends are on it, under one zone name', async () => {
    vi.stubEnv('TZ', 'America/Chicago');
    vi.resetModules();
    const { windowText } = await import('./job-offers');
    expect(windowText('2030-01-05T15:00:00Z', '2030-01-05T17:00:00Z')).toBe(
      'Sat, Jan 5, 9:00 AM to 11:00 AM CST',
    );
    // overnight: both days
    expect(windowText('2030-01-06T04:00:00Z', '2030-01-06T07:00:00Z')).toBe(
      'Sat, Jan 5, 10:00 PM CST to Sun, Jan 6, 1:00 AM CST',
    );
    // the clocks change inside it: both zone names
    expect(windowText('2030-03-10T07:30:00Z', '2030-03-10T08:30:00Z')).toBe(
      'Sun, Mar 10, 1:30 AM CST to Sun, Mar 10, 3:30 AM CDT',
    );
  });
});
