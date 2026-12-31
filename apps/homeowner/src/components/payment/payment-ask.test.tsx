import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ASK_COPY, NOT_THE_PAYER } from '../../lib/payment/status';
import { render, testServices } from '../../lib/test-services';
import { PaymentAskCard, PaymentWay } from './payment-ask';

const REQUEST = '33333333-3333-4333-8333-333333333333';
const ASKS = Object.keys(ASK_COPY) as (keyof typeof ASK_COPY)[];

describe('the pages of the work lead to the payment while it waits for the person', () => {
  it.each(ASKS)(
    '%s: says what is asked for and links the payment page, marked as a draft',
    (ask) => {
      const html = renderToStaticMarkup(<PaymentAskCard requestId={REQUEST} ask={ask} />);
      expect(html).toContain(ASK_COPY[ask].title);
      expect(html).toContain(ASK_COPY[ask].text);
      expect(html).toContain(`href="/service/${REQUEST}/payment"`);
      expect(html).toContain('(Placeholder)');
    },
  );

  it('shows nothing when nothing is asked for, to a reader who does not pay, and while it is read', () => {
    for (const ask of ['none', 'refused', undefined] as const) {
      expect(renderToStaticMarkup(<PaymentAskCard requestId={REQUEST} ask={ask} />)).toBe('');
    }
  });

  it('the quiet way: a link for the payer, who can pay for a reader who is refused, nothing while it is read', () => {
    const { services } = testServices();
    const way = (ask: Parameters<typeof PaymentWay>[0]['ask']) =>
      render(services, <PaymentWay requestId={REQUEST} ask={ask} />);
    expect(way('none')).toContain(`href="/service/${REQUEST}/payment"`);
    expect(way('refused')).toContain(NOT_THE_PAYER);
    expect(way('refused')).toContain('(Placeholder)');
    expect(way('refused')).not.toContain('<a ');
    expect(way(undefined)).toBe('');
    // the card has its own button
    for (const ask of ASKS) expect(way(ask)).toBe('');
  });

  it('no sentence says that the work waits for a card, names an amount, or says that a card was charged', () => {
    for (const ask of ASKS) {
      const { title, text, link } = ASK_COPY[ask];
      expect(`${title} ${text} ${link}`).not.toMatch(/before the work|must|\$|charged|today/i);
    }
  });
});
