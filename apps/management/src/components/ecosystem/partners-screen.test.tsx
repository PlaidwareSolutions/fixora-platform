import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import type { EcosystemRefusal } from '../../lib/ecosystem/refusals';
import { OutcomeView } from './partners-screen';

const said = (refusal: Partial<EcosystemRefusal>): string =>
  renderToStaticMarkup(
    <OutcomeView
      reads={{ failed: false, running: false }}
      outcome={{
        kind: 'refused',
        refusal: { id: 'write_conflict', effect: 'refetch', reference: 'ref-1', ...refusal },
      }}
    />,
  );

it('an entitlement that is there after an earlier try without an answer: the screen says who may have written it', () => {
  expect(said({ earlierSettled: true })).toContain(
    'An earlier try had no clear answer and may have written it.',
  );
  expect(said({})).not.toContain('An earlier try');
  expect(said({})).toContain('Nothing was written.');
});
