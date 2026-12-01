import { describe, expect, it } from 'vitest';

import TradesPage from '../../app/manage/trades/page';
import { ShellContext } from '../../lib/shell-context';
import { render, testServices } from '../../lib/test-services';
import { PAGE_REFUSED } from '../require-permission';

/** The page gate and the static parts of the trades screen (FIX-MGMT-003 D-1, D-8). */
function page(permissions: readonly string[] | undefined, actionsAllowed = true): string {
  const { services } = testServices();
  return render(
    services,
    <ShellContext.Provider value={{ permissions, actionsAllowed }}>
      <TradesPage />
    </ShellContext.Provider>,
  );
}

describe('the trades page (FIX-MGMT-003)', () => {
  it('without trade.manage shows the refusal and mounts no screen', () => {
    for (const permissions of [undefined, [], ['policy-version.read'], ['geography.manage']]) {
      const html = page(permissions);
      expect(html).toContain(PAGE_REFUSED.title);
      expect(html).not.toContain('<h1>Trades and skills</h1>');
    }
  });

  it('with trade.manage mounts the screen with the codes-only and R-1 notices (the controls themselves: browser)', () => {
    const html = page(['policy-version.read', 'trade.manage']);
    expect(html).toContain('<h1>Trades and skills</h1>');
    expect(html).toContain('data-testid="codes-only"');
    expect(html).toContain('data-testid="r1-notice"');
  });
});
