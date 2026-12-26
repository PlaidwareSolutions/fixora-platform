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

  it('the test version is said once, under "About this app" at the foot, and never on the page (rule R-1)', () => {
    const markup = view(false);
    expect(markup.match(/data-testid="r1-notice"/g)).toHaveLength(1);
    expect(markup.match(/Test version/g)).toHaveLength(1);
    const foot = markup.slice(markup.indexOf('</main>'));
    expect(foot).toContain('<summary>About this app</summary>');
    expect(foot).toContain('Test version: do not use with real data.');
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
