import { describe, expect, it, vi } from 'vitest';

import { MANAGEMENT_ENTRY_PERMISSION } from '../lib/access';
import { actionsAllowed, useShell } from '../lib/shell-context';
import { render, testServices } from '../lib/test-services';
import { ShellView } from './shell-frame';

/** FIX-MGMT-001 D7, D9: the shell's navigation, and the online-only rule for authoritative actions. */
function Probe() {
  const shell = useShell();
  return <p data-probe={shell.actionsAllowed ? 'actions-on' : 'actions-off'}>probe</p>;
}

function view(offline: boolean, degraded?: 'unavailable') {
  const { services } = testServices();
  return render(
    services,
    <ShellView
      permissions={[MANAGEMENT_ENTRY_PERMISSION]}
      offline={offline}
      degraded={degraded}
      onRetry={() => undefined}
    >
      <Probe />
    </ShellView>,
  );
}

describe('ShellView', () => {
  it('online and answered: actions are allowed and no notice shows', () => {
    const markup = view(false);
    expect(markup).toContain('data-probe="actions-on"');
    expect(markup).not.toContain('data-testid="offline"');
    expect(markup).not.toContain('data-testid="degraded"');
    expect(markup).toContain('href="/manage"');
  });

  it('every screen says it is a test version (rule R-1), in the menu and at the end of the page', () => {
    const markup = view(false);
    // one of the two is shown, by the width of the window (browser: shell.spec.ts)
    expect(markup.match(/data-testid="r1-notice"/g)).toHaveLength(2);
    expect(markup).toContain('<summary>Test version: not for real data</summary>');
    expect(markup).toContain('Not released: do not use this with real data.');
  });

  it('offline: the notice shows and every screen is told actions are off', () => {
    const markup = view(true);
    expect(markup).toContain('data-testid="offline"');
    expect(markup).toContain('data-probe="actions-off"');
  });

  it('degraded: the notice with a retry shows and actions are off', () => {
    const markup = view(false, 'unavailable');
    expect(markup).toContain('data-testid="degraded"');
    expect(markup).toContain('Try again');
    expect(markup).toContain('data-probe="actions-off"');
  });

  it('actionsAllowed is true only online and not degraded', () => {
    expect(actionsAllowed({ offline: false, degraded: undefined })).toBe(true);
    expect(actionsAllowed({ offline: true, degraded: undefined })).toBe(false);
    expect(actionsAllowed({ offline: false, degraded: 'timeout' })).toBe(false);
  });

  it('outside the shell, actions are off by default', () => {
    const { services } = testServices();
    expect(render(services, <Probe />)).toContain('data-probe="actions-off"');
  });
});

vi.mock('next/navigation', () => ({
  usePathname: () => '/manage',
  useRouter: () => ({ replace: () => undefined, push: () => undefined }),
}));
