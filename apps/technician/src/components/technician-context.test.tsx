import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { StateView } from './state-view';
import { ProfileCard } from './technician-context';

vi.mock('next/navigation', () => ({ usePathname: () => '/credentials' }));

type Technician = Parameters<typeof ProfileCard>[0]['profile']['technician'];
const card = (status: string) =>
  renderToStaticMarkup(
    <ProfileCard
      profile={{
        contractorName: 'Fixture Plumbing',
        technician: {
          id: '00000000-0000-4000-8000-000000000001',
          contractor_id: '00000000-0000-4000-8000-000000000002',
          status,
          service_profile_approved: true,
        } as unknown as Technician,
      }}
    />,
  );

describe('the profile card: what is open and what is one tap away', () => {
  it('the onboarding steps are open until the person is active', () => {
    expect(card('DOCUMENTS_PENDING')).toMatch(/<details[^>]*open=""[^>]*><summary>Onboarding/);
    expect(card('ACTIVE')).toMatch(/<details class="more"><summary>Onboarding/);
  });
  it('a status this app has no words for shows its code at once; a known one keeps it one tap away', () => {
    expect(card('SOMETHING_NEW')).toMatch(/<details[^>]*open=""[^>]*><summary>Details for support/);
    expect(card('SUSPENDED')).toMatch(/<details class="more"><summary>Details for support/);
  });
});

describe('a refused page has a way on', () => {
  it('leads to the start page where trying again changes nothing', () => {
    expect(renderToStaticMarkup(<StateView state="forbidden" />)).toContain('Go to the start page');
    expect(renderToStaticMarkup(<StateView state="unavailable" />)).not.toContain(
      'Go to the start page',
    );
  });
});
