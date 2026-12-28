import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Refusal } from '../../lib/commands/refusals';
import { OutcomeNotice } from './outcome';

const said = (refusal: Partial<Refusal<string>>): string =>
  renderToStaticMarkup(
    <OutcomeNotice
      outcome={{
        kind: 'refused',
        refusal: { id: 'x', effect: 'refetch', reference: '', ...refusal },
      }}
      copyOf={() => ({ title: 'One is open already', body: 'Nothing was changed.' })}
    />,
  );

describe('a refused command', () => {
  it('says that nothing was changed when no earlier try is unclear', () => {
    expect(said({})).toContain('Nothing was changed.');
  });
  it('does not say so after an earlier try without a clear answer; the title and the reason stay', () => {
    const out = said({ earlierUnknown: true, because: 'The account has this role already.' });
    expect(out).toContain('One is open already');
    expect(out).toContain('The account has this role already. An earlier try of this had no clear');
    expect(out).not.toContain('Nothing was changed');
  });
});
