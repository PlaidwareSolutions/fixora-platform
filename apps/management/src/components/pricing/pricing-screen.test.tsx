import { describe, expect, it } from 'vitest';

import PricingPage from '../../app/manage/pricing/page';
import { ShellContext } from '../../lib/shell-context';
import { render, testServices } from '../../lib/test-services';
import { PAGE_REFUSED } from '../require-permission';

function page(permissions: readonly string[] | undefined): string {
  const { services } = testServices();
  return render(
    services,
    <ShellContext.Provider value={{ permissions, actionsAllowed: true }}>
      <PricingPage />
    </ShellContext.Provider>,
  );
}

describe('the price list page (FIX-MGMT-008)', () => {
  it('without trade.manage shows the refusal and mounts no screen', () => {
    for (const permissions of [undefined, [], ['policy-version.read']]) {
      const html = page(permissions);
      expect(html).toContain(PAGE_REFUSED.title);
      expect(html).not.toContain('<h1>Lowest job prices</h1>');
    }
  });

  it('says at the top that the amounts are examples and the live service does not accept them', () => {
    const html = page(['policy-version.read', 'trade.manage']);
    expect(html).toContain('<h1>Lowest job prices</h1>');
    expect(html).toContain('example amounts for testing (Placeholder)');
    expect(html).toContain('the live service does not accept these');
  });
});
