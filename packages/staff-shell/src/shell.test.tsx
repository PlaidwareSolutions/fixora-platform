import { afterEach, describe, expect, it, vi } from 'vitest';

import { accessFromResult, decideContext } from './access.js';
import { GateView } from './access-gate.js';
import { buildStaffServices } from './services.js';
import { StateView } from './state-view.js';
import {
  CONFIGURED,
  TEST_PROFILE,
  render,
  scriptedProvider,
  testServices,
} from './test-support.js';

/**
 * The parts of the shared shell that each application parameterises (FIX-SEC-005 Part 2b): the entry
 * permission, the brand and copy of its profile, and the services it builds. The applications' own
 * suites prove their profiles; these tests prove the shell honours whatever profile it is given.
 */

const ME = (permissions: string[]) => ({
  registered: true,
  account_status: 'ACTIVE',
  user_id: 'u-1',
  permissions,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the shared access rules take the application entry permission', () => {
  it('admits only with the entry permission it is given', () => {
    expect(decideContext(ME(['a.read']), 'a.read')).toMatchObject({ phase: 'granted' });
    expect(decideContext(ME(['a.read']), 'b.read')).toEqual({
      phase: 'denied',
      state: 'forbidden',
    });
    expect(decideContext(ME([]), 'a.read')).toEqual({ phase: 'denied', state: 'forbidden' });
    expect(
      accessFromResult(
        { ok: true, status: 200, data: ME(['b.read']), replayed: false, correlationId: 'c' },
        'a.read',
      ),
    ).toEqual({ phase: 'denied', state: 'forbidden' });
  });
});

describe('the gate view follows the profile', () => {
  it('shows the profile brand on every screen and the profile shell for a grant', () => {
    const { services } = testServices();
    const screen = render(
      services,
      <GateView
        outcome={{ kind: 'screen', state: 'signed_out', signIn: true }}
        onRetry={() => undefined}
      >
        <p>page</p>
      </GateView>,
    );
    expect(screen).toContain('<span class="brand">Fixora test</span>');
    const shell = render(
      services,
      <GateView outcome={{ kind: 'shell', permissions: ['a.read'] }} onRetry={() => undefined}>
        <p>page</p>
      </GateView>,
    );
    expect(shell).toContain('data-testid="shell"');
    expect(shell).toContain('<p>page</p>');
  });

  it('puts the profile sentences over the shared copy, state by state', () => {
    const { services } = testServices();
    const base = render(services, <StateView state="sign_in_required" />);
    expect(base).toContain('Sign in with your work email.');
    const own = render(
      services,
      <StateView state="sign_in_required" override={{ body: 'Only for the test team.' }} />,
    );
    expect(own).toContain('Only for the test team.');
    expect(own).not.toContain('Sign in with your work email.');
  });
});

describe('the shared services', () => {
  it('send the cookie to the application origin only when the settings say so', async () => {
    const seen: RequestInit[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        seen.push(init);
        return Promise.resolve(
          new Response(JSON.stringify({ data: { registered: false }, meta: {} }), { status: 200 }),
        );
      }),
    );
    for (const sameOriginApi of [true, false]) {
      const services = buildStaffServices({
        settings: { ...CONFIGURED, sameOriginApi },
        profile: TEST_PROFILE,
        createProvider: () => scriptedProvider(),
      });
      await services.api?.call('getCurrentUserContext', {});
    }
    expect(seen.map((init) => init.credentials)).toEqual(['same-origin', 'omit']);
  });

  it('drop what was typed at sign-out, and use the provider the application composed', async () => {
    const provider = scriptedProvider();
    const services = buildStaffServices({
      settings: CONFIGURED,
      profile: TEST_PROFILE,
      createProvider: () => provider,
    });
    expect(services.provider).toBe(provider);
    expect(services.profile).toBe(TEST_PROFILE);
    await services.session.restore();
    services.drafts.set('scope:note', 'typed');
    await services.session.signOut();
    expect(services.drafts.get('scope:note')).toBeUndefined();
  });
});
