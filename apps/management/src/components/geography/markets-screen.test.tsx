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
  it('without geography.read shows the refusal and mounts no screen', () => {
    for (const permissions of [undefined, [], ['policy-version.read'], ['geography.manage']]) {
      const html = page(permissions);
      expect(html).toContain(PAGE_REFUSED.title);
      expect(html).not.toContain('<h1>Markets</h1>');
    }
  });

  it('with geography.read mounts the screen with the two notices of what is not here (the controls themselves: browser AC-3)', () => {
    const html = page(['policy-version.read', 'geography.read']);
    expect(html).toContain('<h1>Markets</h1>');
    expect(html).toContain('data-testid="no-create"');
    expect(html).toContain('data-testid="no-demand"');
    // the decision numbers stay in the code (OD-W8-09, OD-W8-11), never in the sentence
    expect(html).not.toMatch(/OD-W/);
  });
});
