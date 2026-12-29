import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { CancelRefusal } from '../../lib/tracking/use-request-cancel';
import { CancelRequestView } from './cancel-request';

const noop = () => undefined;
const html = (refusal: CancelRefusal, underWay: boolean) =>
  renderToStaticMarkup(
    <CancelRequestView
      ends="visit"
      reasons={[]}
      open
      sending={false}
      refusal={refusal}
      underWay={underWay}
      reference={undefined}
      onOpen={noop}
      onSend={noop}
      onBack={noop}
    />,
  );

describe('a refused cancel of the whole request', () => {
  it('says who can stop the visit only while it is under way, with the way to support', () => {
    const said = html('changed', true);
    expect(said).toContain('only a person at Fixora can stop this visit now');
    expect(said).toContain('href="/support"');
    expect(html('changed', false)).not.toMatch(/on the way|has arrived/);
  });
});
