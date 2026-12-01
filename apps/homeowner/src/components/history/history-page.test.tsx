import { describe, expect, it, vi } from 'vitest';

// a server render reads the "restoring" snapshot; these tests render the signed-in page
vi.mock('../../lib/app-context', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSessionState: () => ({ status: 'signed_in' }),
  useSessionStatus: () => 'signed_in',
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/history',
  useRouter: () => ({ replace: () => undefined, push: () => undefined }),
  useSearchParams: () => new URLSearchParams('property=11111111-1111-4111-8111-111111111111'),
}));

import { HISTORY_WORDS } from '../../lib/history/words';
import { render, testServices } from '../../lib/test-services';
import { AppShell } from '../app-shell';
import { ServiceHistoryPage } from './history-screen';

/** FIX-HO-015 D-10, D-11: the page and its header entry, signed in, before any server answer. */
describe('FIX-HO-015 the history page', () => {
  it('shows the heading and the loading state; nothing from the server is shown before its read', () => {
    const { services } = testServices();
    const html = render(services, <ServiceHistoryPage />);
    expect(html).toContain(`<h1>${HISTORY_WORDS.pageHeading}</h1>`);
    expect(html).toContain('data-state="loading"');
    expect(html).not.toContain('data-testid="history-entry"');
    expect(html).not.toContain(HISTORY_WORDS.empty);
  });

  it('the header names the history for a signed-in person, in every environment (no interim wording)', () => {
    for (const appEnv of ['development', 'staging', 'production'] as const) {
      const { services } = testServices();
      const html = render(
        { ...services, settings: { ...services.settings, appEnv } },
        <AppShell>
          <p>child</p>
        </AppShell>,
      );
      expect(html, appEnv).toContain(`href="/history">${HISTORY_WORDS.navLabel}</a>`);
    }
  });
});
