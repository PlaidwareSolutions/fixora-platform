import { describe, expect, it } from 'vitest';

import MarketsPage from '../../app/manage/markets/page';
import { ShellContext } from '../../lib/shell-context';
import { render, testServices } from '../../lib/test-services';
import { PAGE_REFUSED } from '../require-permission';

/** The page gate and the static parts of the markets screen (FIX-MGMT-002 D-1, D-8, D-9). */
function page(permissions: readonly string[] | undefined, actionsAllowed = true): string {
  const { services } = testServices();
  return render(
    services,
    <ShellContext.Provider value={{ permissions, actionsAllowed }}>
      <MarketsPage />
    </ShellContext.Provider>,
  );
}

describe('the markets page (FIX-MGMT-002)', () => {
  it('without geography.read shows the refusal and mounts no screen (no read is sent)', () => {
    for (const permissions of [undefined, [], ['policy-version.read'], ['geography.manage']]) {
      const html = page(permissions);
      expect(html).toContain(PAGE_REFUSED.title);
      expect(html).not.toContain('<h1>Markets</h1>');
    }
  });

  it('with geography.read mounts the screen, says no create or activate control exists and shows no demand count (AC-3)', () => {
    const html = page(['policy-version.read', 'geography.read']);
    expect(html).toContain('<h1>Markets</h1>');
    expect(html).toContain('data-testid="no-create"');
    expect(html).toContain('data-testid="no-demand"');
    expect(html).toContain('data-testid="r1-notice"');
    expect(html).not.toMatch(/[Cc]reate a market|Activate/);
  });
});
