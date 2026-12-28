import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: () => undefined }),
  usePathname: () => '/',
}));

import { render, scriptedProvider, testServices } from '../../lib/test-services';
import { ForgotPasswordFlow } from './forgot-password-flow';
import { ResetPasswordFlow } from './reset-password-flow';
import { SignUpFlow } from './sign-up-flow';

/** FIX-HO-021 D12: Fixora sets no password rule (OD-HO-021-03); the provider's policy applies. */
describe('the password forms', () => {
  const { services } = testServices(scriptedProvider({ methods: ['email_code', 'password'] }));

  it('sign-up starts with the address only: no password field exists before the address is proven', () => {
    const markup = render(services, <SignUpFlow />);
    expect(markup).toContain('type="email"');
    expect(markup).not.toContain('type="password"');
    expect(markup).not.toContain('type="checkbox"');
  });

  it('forgot-password asks for an address only', () => {
    const markup = render(services, <ForgotPasswordFlow />);
    expect(markup).not.toContain('type="password"');
    expect(markup).toContain('Email me a reset link');
  });

  it('the reset page shows nothing of a token before the browser has read the address', () => {
    const markup = render(services, <ResetPasswordFlow />);
    expect(markup).toContain('data-state="loading"');
    expect(markup).not.toContain('type="password"');
  });

  it('every form says itself what is missing: none leaves it to the browser (FIX-HO-020 A7)', () => {
    for (const form of [<SignUpFlow key="up" />, <ForgotPasswordFlow key="forgot" />]) {
      const markup = render(services, form);
      expect(markup).toMatch(/<form[^>]* noValidate/i);
      expect(markup).toContain('required');
      expect(markup).not.toContain('aria-invalid');
    }
  });
});
