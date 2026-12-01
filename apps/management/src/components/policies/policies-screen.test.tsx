import { describe, expect, it } from 'vitest';

import PoliciesPage from '../../app/manage/policies/page';
import { ShellContext } from '../../lib/shell-context';
import { render, testServices } from '../../lib/test-services';
import { PAGE_REFUSED } from '../require-permission';

/** The page gate and the static parts of the policies screen (FIX-MGMT-004 D-1). */
function page(permissions: readonly string[] | undefined): string {
  const { services } = testServices();
  return render(
    services,
    <ShellContext.Provider value={{ permissions, actionsAllowed: true }}>
      <PoliciesPage />
    </ShellContext.Provider>,
  );
}

describe('the policies page (FIX-MGMT-004)', () => {
  it('without policy-version.read shows the refusal and mounts no screen', () => {
    for (const permissions of [undefined, [], ['geography.read'], ['policy-version.create']]) {
      const html = page(permissions);
      expect(html).toContain(PAGE_REFUSED.title);
      expect(html).not.toContain('<h1>Policies</h1>');
    }
  });

  it('with policy-version.read mounts the screen; the decision lookup only with policy-decision.read', () => {
    const html = page(['policy-version.read']);
    expect(html).toContain('<h1>Policies</h1>');
    expect(html).toContain('data-testid="r1-notice"');
    expect(html).not.toContain('data-testid="decision-lookup"');
    expect(page(['policy-version.read', 'policy-decision.read'])).toContain(
      'data-testid="decision-lookup"',
    );
  });
});
