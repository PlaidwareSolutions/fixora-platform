import { describe, expect, it, vi } from 'vitest';

// a server render reads the "restoring" snapshot; these tests render the signed-in page (review M-1)
vi.mock('../../lib/app-context', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSessionState: () => ({ status: 'signed_in' }),
  useSessionStatus: () => 'signed_in',
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/maintenance',
  useRouter: () => ({ replace: () => undefined, push: () => undefined }),
  useSearchParams: () => new URLSearchParams('property=11111111-1111-4111-8111-111111111111'),
}));

import type { AppServices } from '../../lib/app-context';
import { RECORD_WORDS } from '../../lib/records/words';
import { render, testServices } from '../../lib/test-services';
import { AppShell } from '../app-shell';
import { MaintenancePage } from './records-screen';
import { PLACEHOLDER } from '../placeholder';

type Env = 'development' | 'staging' | 'production';

/** Services whose API throws on any call, counting the attempts. */
function servicesFor(appEnv: Env): { services: AppServices; calls: string[] } {
  const { services } = testServices();
  const calls: string[] = [];
  const api = {
    call: (operation: string) => {
      calls.push(operation);
      throw new Error(`no API call is allowed here: ${operation}`);
    },
  };
  return {
    services: { ...services, api, settings: { ...services.settings, appEnv } },
    calls,
  };
}

describe('FIX-HO-016 D-2, review M-1: the production refusal of the center page', () => {
  it('production: the neutral sentence, no interim label, no record section, no API call', () => {
    const { services, calls } = servicesFor('production');
    const html = render(services, <MaintenancePage />);
    expect(html).toContain(RECORD_WORDS.notAvailable);
    expect(html).toContain('data-testid="records-not-available"');
    expect(html).not.toContain(PLACEHOLDER);
    expect(html).not.toContain(RECORD_WORDS.pageHeading);
    expect(html).not.toContain('data-state="loading"');
    expect(calls).toEqual([]);
  });

  it('development and staging: the center under the interim label', () => {
    for (const env of ['development', 'staging'] as const) {
      const { services } = servicesFor(env);
      const html = render(services, <MaintenancePage />);
      expect(html).toContain(PLACEHOLDER);
      expect(html).toContain(RECORD_WORDS.pageHeading);
      expect(html).not.toContain(RECORD_WORDS.notAvailable);
    }
  });
});

describe('FIX-HO-016 D-17, review M-1: the header entry', () => {
  const link = 'href="/maintenance"';
  it('production: no Maintenance link', () => {
    const html = render(servicesFor('production').services, <AppShell>x</AppShell>);
    expect(html).not.toContain(link);
    expect(html).not.toContain(`>${RECORD_WORDS.navLabel}<`);
  });

  it('staging and development: the Maintenance link', () => {
    for (const env of ['development', 'staging'] as const) {
      const html = render(servicesFor(env).services, <AppShell>x</AppShell>);
      expect(html).toContain(link);
      expect(html).toContain(`>${RECORD_WORDS.navLabel}<`);
    }
  });
});
