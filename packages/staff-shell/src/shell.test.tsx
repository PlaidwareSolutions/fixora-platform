import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type NavEntry,
  accessFromResult,
  decideContext,
  holdsAny,
  navigationFor,
  nextAccess,
} from './access.js';
import { AboutThisApp, TEST_VERSION_TEXT } from './about-this-app.js';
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

  it('a single key behaves exactly as a list of that one key (the Management rule is unchanged)', () => {
    const cases = [['a.read'], ['b.read'], [], ['a.read', 'b.read'], ['a.readx'], ['A.READ']];
    for (const held of cases) {
      expect(decideContext(ME(held), 'a.read')).toEqual(decideContext(ME(held), ['a.read']));
    }
    expect(decideContext(ME(['a.readx']), 'a.read')).toEqual({
      phase: 'denied',
      state: 'forbidden',
    });
  });

  it('a list admits a person who holds any one of its keys, and only then (founder round 32)', () => {
    const entry = ['a.read', 'b.read'] as const;
    expect(decideContext(ME(['a.read']), entry)).toMatchObject({ phase: 'granted' });
    expect(decideContext(ME(['b.read']), entry)).toMatchObject({ phase: 'granted' });
    expect(decideContext(ME(['b.read', 'a.read']), entry)).toMatchObject({ phase: 'granted' });
    expect(decideContext(ME(['c.read']), entry)).toEqual({ phase: 'denied', state: 'forbidden' });
    expect(decideContext(ME([]), entry)).toEqual({ phase: 'denied', state: 'forbidden' });
    expect(
      accessFromResult(
        { ok: true, status: 200, data: ME(['b.read']), replayed: false, correlationId: 'c' },
        entry,
      ),
    ).toMatchObject({ phase: 'granted', permissions: ['b.read'] });
    // the other checks still come first: a list never admits an unregistered or restricted account
    expect(decideContext({ registered: false, permissions: ['a.read'] }, entry)).toEqual({
      phase: 'denied',
      state: 'not_registered',
    });
    expect(decideContext({ ...ME(['a.read']), account_status: 'SUSPENDED' }, entry)).toEqual({
      phase: 'denied',
      state: 'account_restricted',
    });
  });

  it('an empty entry list admits nobody (fail closed)', () => {
    expect(decideContext(ME(['a.read', 'b.read']), [])).toEqual({
      phase: 'denied',
      state: 'forbidden',
    });
  });

  it('holdsAny reads one key or any key of a list', () => {
    expect(holdsAny(['a.read'], 'a.read')).toBe(true);
    expect(holdsAny(['a.read'], 'b.read')).toBe(false);
    expect(holdsAny(['b.read'], ['a.read', 'b.read'])).toBe(true);
    expect(holdsAny(['c.read'], ['a.read', 'b.read'])).toBe(false);
    expect(holdsAny(['a.read'], [])).toBe(false);
  });
});

describe('a granted re-ask replaces the permission list (founder round 32)', () => {
  const entry = ['a.read', 'b.read'] as const;

  it('a narrower grant replaces the wider one: the list is the latest answer, never a union', () => {
    const wide = decideContext(ME(['a.read', 'b.read']), entry);
    const narrow = decideContext(ME(['b.read']), entry);
    const next = nextAccess(wide, narrow);
    expect(next).toEqual(narrow);
    expect(next.phase === 'granted' && next.permissions).toEqual(['b.read']);
  });

  it('a degraded grant that is then answered with a narrower one takes the narrower list', () => {
    const wide = decideContext(ME(['a.read', 'b.read']), entry);
    const degraded = nextAccess(wide, { phase: 'denied', state: 'unavailable' });
    expect(degraded).toMatchObject({ phase: 'granted', degraded: 'unavailable' });
    expect(nextAccess(degraded, decideContext(ME(['b.read']), entry))).toEqual(
      decideContext(ME(['b.read']), entry),
    );
  });
});

describe('the shared navigation takes one key or a list per entry', () => {
  const NAV: readonly NavEntry[] = [
    { label: 'Home', path: '/', permission: ['a.read', 'b.read'] },
    { label: 'A', path: '/a', permission: 'a.read' },
    { label: 'B', path: '/b', permission: 'b.read' },
    { label: 'Never', path: '/n', permission: [] },
  ];
  const paths = (held: string[]) => navigationFor(NAV, held).map((e) => e.path);

  it('shows an entry when the list holds its key or any key of its list', () => {
    expect(paths(['a.read'])).toEqual(['/', '/a']);
    expect(paths(['b.read'])).toEqual(['/', '/b']);
    expect(paths(['a.read', 'b.read'])).toEqual(['/', '/a', '/b']);
    expect(paths(['c.read'])).toEqual([]);
    expect(paths([])).toEqual([]);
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

describe('the test version is said small, on the sign-in page and at the foot (rule R-1)', () => {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  const gate = (signIn: boolean) =>
    render(
      services,
      <GateView
        outcome={{ kind: 'screen', state: signIn ? 'sign_in_required' : 'forbidden', signIn }}
        onRetry={() => undefined}
      >
        <p>page</p>
      </GateView>,
    );

  it('once, after the sign-in form, and on no other screen of the gate', () => {
    const markup = gate(true);
    expect(markup.match(/Test version: do not use with real data\./g)).toHaveLength(1);
    expect(markup.indexOf('Test version')).toBeGreaterThan(markup.lastIndexOf('</form>'));
    expect(gate(false)).not.toContain('Test version');
  });

  it('under "About this app", closed until somebody asks', () => {
    const markup = render(services, <AboutThisApp brand="Fixora test" />);
    expect(markup).toContain('<summary>About this app</summary>');
    expect(markup).not.toContain('<details open');
    expect(markup).toContain(TEST_VERSION_TEXT);
  });
});
