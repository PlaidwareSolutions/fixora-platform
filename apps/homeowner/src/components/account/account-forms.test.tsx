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

  it('sign-up asks for an email and a new password with no length, pattern or strength rule', () => {
    const markup = render(services, <SignUpFlow />);
    expect(markup).toContain('autoComplete="new-password"');
    expect(markup).toContain('type="password"');
    expect(markup).not.toMatch(/minlength|maxlength|pattern=|meter|strength/i);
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
});
