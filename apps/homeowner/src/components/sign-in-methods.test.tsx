import { describe, expect, it } from 'vitest';

import { SignInMethods } from './sign-in-methods';
import { render, scriptedProvider, testServices } from '../lib/test-services';

describe('SignInMethods', () => {
  it('asks for no consent and offers email code only, with no OAuth button (AC-06, review 3)', () => {
    const { services } = testServices();
    const markup = render(services, <SignInMethods />);
    expect(markup).toContain('Email me a code');
    expect(markup).not.toContain('type="checkbox"');
    expect(markup).not.toContain('role="checkbox"');
    expect(markup).not.toMatch(/consent|marketing|waitlist|training|narration/i);
    expect(markup).not.toContain('Continue with Google');
    expect(markup).not.toContain('Continue with Apple');
    expect(markup).not.toContain('type="password"');
    expect(markup).not.toContain('passkey');
  });

  it('shows a method only when the provider configuration offers it', () => {
    const { services } = testServices(
      scriptedProvider({
        methods: ['email_code', 'password', 'passkey'],
        oauthProviders: ['google'],
      }),
    );
    const markup = render(services, <SignInMethods />);
    expect(markup).toContain('type="password"');
    expect(markup).toContain('Continue with Google');
    expect(markup).not.toContain('Continue with Apple');
    expect(markup).not.toContain('type="checkbox"');
  });

  it('links the password form to sign-up and reset, and shows no passkey control before the browser says it can (FIX-HO-021 D8)', () => {
    const { services } = testServices(
      scriptedProvider({ methods: ['email_code', 'password', 'passkey'] }),
    );
    const markup = render(services, <SignInMethods />);
    expect(markup).toContain('href="/forgot-password"');
    expect(markup).toContain('href="/sign-up"');
    // a server render has no passkey support, so no passkey control is shown
    expect(markup).not.toContain('Sign in with a passkey');
    // the password field is the existing sign-in one: no length or pattern rule of Fixora's
    expect(markup).not.toMatch(/minlength|pattern=/i);
  });

  it('says sign-in is unavailable when the provider offers nothing', () => {
    const { services } = testServices(scriptedProvider({ methods: [] }));
    expect(render(services, <SignInMethods />)).toContain('data-state="sign_in_unavailable"');
  });
});
