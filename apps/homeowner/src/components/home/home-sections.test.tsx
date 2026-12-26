import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), useSearchParams: () => new Map() }));

import type { CaseRow, RequestRow, ServicesView } from '../../lib/services/load';
import { render, testServices } from '../../lib/test-services';
import { OpenServices } from './home-sections';

const HOME = { propertyId: 'p', address: '1 A St', zone: null };
const openCase = (n: number): CaseRow => ({
  kind: 'case',
  key: `c${String(n)}`,
  home: HOME,
  caseId: `c${String(n)}`,
  at: '2026-01-05T18:00:00Z',
  status: 'DRAFT',
});
const ended = (outcome: 'cancelled' | 'none'): RequestRow => ({
  kind: 'request',
  key: 'r',
  home: HOME,
  caseId: 'c',
  at: '2026-01-05T18:00:00Z',
  requestId: 'r',
  tradeCode: 'HVAC',
  outcome,
  standing: 'ended',
  visit: undefined,
  work: undefined,
  window: undefined,
  windowZone: undefined,
});
const show = (view: Partial<ServicesView>): string =>
  render(
    testServices().services,
    <OpenServices
      view={{ open: [], ended: [], mayHaveOlder: false, notRead: false, ...view }}
      showHome={false}
    />,
  );

describe('the open services of the home page', () => {
  it('a cancelled request is kept behind a tap, one nobody could take is said at once', () => {
    const cancelled = show({ ended: [ended('cancelled')] });
    expect(cancelled).toContain('No longer open (');
    expect(cancelled).not.toContain('<details data-testid="ended-services" open');
    const nobody = show({ ended: [ended('none')] });
    expect(nobody).toContain('<details data-testid="ended-services" open');
    expect(nobody).toContain('No technician available');
  });

  it('says when a part was refused', () => {
    expect(show({ notRead: true })).toContain('services-not-read');
    expect(show({})).not.toContain('services-not-read');
  });

  it('names a number of all only when the server gave them all', () => {
    const open = [1, 2, 3, 4].map(openCase);
    expect(show({ open })).toContain('See all 4');
    const cut = show({ open, mayHaveOlder: true });
    expect(cut).toContain('See all services');
    expect(show({ open, notRead: true })).not.toContain('See all 4');
    expect(cut).not.toContain('See all 4');
    expect(show({ open: open.slice(0, 2), mayHaveOlder: true })).toContain('services-older');
    expect(show({ open: open.slice(0, 3) })).not.toContain('See all');
  });
});
