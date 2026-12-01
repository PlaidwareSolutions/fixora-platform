import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ConfirmationFacts, POWER_TEXT } from './action-panel';

const html = (reason: string | null, power: boolean): string =>
  renderToStaticMarkup(<ConfirmationFacts id="x" reason={reason} power={power} />);

/** The facts every confirmation states under its statement (FIX-MGMT-014 D-1, D-4). */
describe('ConfirmationFacts', () => {
  it('quotes the reason recorded and says no earlier entry is edited', () => {
    const shown = html('Quarterly <review>', false);
    expect(shown).toContain('data-fact="reason"');
    expect(shown).toContain('<q data-testid="x-facts-reason">Quarterly &lt;review&gt;</q>');
    expect(shown).toContain('No earlier entry is edited.');
    expect(shown).not.toContain('data-fact="no-reason"');
    expect(shown).not.toContain(POWER_TEXT);
  });

  it('says plainly when the command records no reason, and never offers one', () => {
    const shown = html(null, false);
    expect(shown).toContain('data-fact="no-reason"');
    expect(shown).toContain('This command records no reason');
    expect(shown).not.toContain('data-fact="reason"');
  });

  it('states the sign-in rule for a power action only', () => {
    expect(html('Why', true)).toContain(POWER_TEXT);
    expect(html(null, true)).toContain('data-fact="power"');
    expect(html(null, false)).not.toContain('data-fact="power"');
  });
});
