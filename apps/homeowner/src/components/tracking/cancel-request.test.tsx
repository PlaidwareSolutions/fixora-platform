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
      step="form"
      sending={false}
      refusal={refusal}
      underWay={underWay}
      reference={undefined}
      onStep={noop}
      onVisit={noop}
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

describe('one "Cancel" for both', () => {
  const view = (over: Partial<Parameters<typeof CancelRequestView>[0]>) =>
    renderToStaticMarkup(
      <CancelRequestView
        ends="visit"
        reasons={['OTHER']}
        step="closed"
        sending={false}
        refusal={undefined}
        underWay={false}
        reference={undefined}
        onStep={noop}
        onVisit={noop}
        onSend={noop}
        onBack={noop}
        {...over}
      />,
    );
  it('asks which only where both can be cancelled, and goes straight to the request where only that can', () => {
    const both = view({ visitToo: true });
    expect(both).toContain('data-testid="cancel-ask"');
    expect(both).not.toMatch(/cancel-open|cancel-request-open/);
    const one = view({});
    expect(one).toContain('data-testid="cancel-request-open"');
    expect(one).not.toMatch(/cancel-ask|cancel-open/);
  });
  it('says at each choice what it ends, and offers a way back', () => {
    const asked = view({ visitToo: true, step: 'ask' });
    expect(asked).toContain('This ends the whole request, not only this visit. Nobody will come.');
    expect(asked).toContain('ends this visit only. Your request stays open.');
    expect(asked).toContain('data-testid="cancel-question-back"');
    // whether the technician can set another time is not known here, so it is not promised
    expect(asked).not.toMatch(/new time|another time/i);
  });
  it('drops the visit from the open question once it can no longer be cancelled', () => {
    const asked = view({ step: 'ask' });
    expect(asked).not.toContain('cancel-open');
    expect(asked).toContain('cancel-request-open');
  });
  it('offers nothing before it is known which can be cancelled', () => {
    expect(view({ ready: false })).toBe('');
    expect(view({ ready: false, step: 'form' })).toContain('cancel-form');
  });
  it('with neither says what to do instead, and nothing where that is not known', () => {
    expect(view({ reasons: [] })).toBe('');
    for (const none of ['under_way', 'work_started', 'not_here'] as const) {
      const html = view({ reasons: [], none });
      expect(html).toContain('href="/support"');
      expect(html).not.toContain('<button');
      expect(html.includes('on the way')).toBe(none === 'under_way');
    }
  });
});
