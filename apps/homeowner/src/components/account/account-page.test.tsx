import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/account' }));

import { render, testServices } from '../../lib/test-services';
import { PlaceRows } from './account-page';

const failed = { phase: 'error', state: 'unavailable', failure: {} } as never;
const none = (): void => undefined;

describe('the rows of the Account page', () => {
  it('a failed read of the homes or the household is said in its place; My homes stays', () => {
    const html = render(
      testServices().services,
      <PlaceRows homes={failed} me={failed} onRetryHomes={none} onRetryMe={none} />,
    );
    expect(html).toContain('My homes');
    expect(html).toContain('Your homes could not be shown.');
    expect(html).toContain('Your household could not be shown.');
    expect(html.match(/Try again/g)).toHaveLength(2);
    // nothing is offered from an answer that never came
    expect(html).not.toContain('Add your home');
  });
});
