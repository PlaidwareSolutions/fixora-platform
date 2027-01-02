import { describe, expect, it, vi } from 'vitest';

// a server render always reads the "restoring" snapshot; these tests render the client's states
const held = vi.hoisted(() => ({ state: { status: 'restoring' } }));
vi.mock('../lib/app-context', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSessionState: () => held.state,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/onboarding/household',
  useRouter: () => ({ replace: () => undefined, push: () => undefined }),
}));

import { Protected } from './protected';
import { render, scriptedProvider, testServices } from '../lib/test-services';

describe('Protected (AC-07, AC-08)', () => {
  it('renders nothing protected while signed out or restoring', () => {
    const { services } = testServices();
    held.state = { status: 'signed_out' };
    const markup = render(services, <Protected>SECRET-CONTENT</Protected>);
    expect(markup).not.toContain('SECRET-CONTENT');
    expect(markup).toContain('data-state="loading"');
  });

  it('keeps the screen and its input mounted beside the sign-in again panel when the session expired', async () => {
    const { services, session } = testServices(scriptedProvider({ methods: ['email_code'] }));
    await session.restore();
    session.markExpired();
    held.state = session.getState();
    const markup = render(services, <Protected>UNSENT-FORM-INPUT</Protected>);
    expect(markup).toContain('UNSENT-FORM-INPUT');
    expect(markup).toContain('data-state="session_expired"');
    expect(markup).toContain('Your session has ended');
    expect(markup).toContain('Email me a code');
  });

  it('a step that needs a recent sign-in never says that the session has ended', async () => {
    const { services, session } = testServices(scriptedProvider({ methods: ['email_code'] }));
    await session.restore();
    session.markExpired('recent_sign_in');
    held.state = session.getState();
    const markup = render(services, <Protected>UNSENT-FORM-INPUT</Protected>);
    expect(markup).toContain('Confirm it is you');
    expect(markup).toContain('You are still signed in.');
    expect(markup).not.toContain('Your session has ended');
    expect(markup).toContain('UNSENT-FORM-INPUT');
    expect(markup).toContain('Email me a code');
  });

  it('shows the provider-unavailable retry state, neither signed in nor out, when the provider is down', async () => {
    const { services, session } = testServices(
      scriptedProvider({ restore: () => Promise.resolve('unavailable') }),
    );
    await session.restore();
    held.state = session.getState();
    const markup = render(services, <Protected>SECRET-CONTENT</Protected>);
    expect(markup).toContain('data-state="provider_unavailable"');
    // FIX-HO-020: the state takes the place of the page, so the page keeps its one heading
    expect(markup.match(/<h1[ >]/g)).toHaveLength(1);
    expect(markup).toContain('<h1>Sign in</h1>');
    expect(markup).toContain('Try again');
    expect(markup).not.toContain('SECRET-CONTENT');
  });
});
