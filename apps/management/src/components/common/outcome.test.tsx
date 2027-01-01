import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Refusal } from '../../lib/commands/refusals';
import { OutcomeNotice } from './outcome';

const said = (refusal: Partial<Refusal<string>>): string =>
  renderToStaticMarkup(
    <OutcomeNotice
      reads={{ failed: false, running: false }}
      outcome={{
        kind: 'refused',
        refusal: { id: 'x', effect: 'refetch', reference: '', ...refusal },
      }}
      copyOf={({ because }) => ({
        title: 'One is open already',
        body: `${because === undefined ? '' : `${because} `}Nothing was changed.`,
      })}
    />,
  );

describe('a refused command', () => {
  it('says that nothing was changed when no earlier try is unclear', () => {
    expect(said({})).toContain('Nothing was changed.');
  });
  it('says it of this try only after an earlier one without a clear answer; the title and the reason stay', () => {
    const out = said({ earlierUnknown: true, because: 'The account is suspended now.' });
    expect(out).toContain('One is open already');
    expect(out).toContain(
      'The account is suspended now. Nothing was changed. This answer is about this try only: an earlier try had no clear answer',
    );
  });
});
