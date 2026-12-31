import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ASK_COPY } from '../../lib/payment/status';
import { PaymentAskCard } from './payment-ask';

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

  it('no sentence says that the work waits for a card, names an amount, or says that a card was charged', () => {
    for (const ask of ASKS) {
      const { title, text, link } = ASK_COPY[ask];
      expect(`${title} ${text} ${link}`).not.toMatch(/before the work|must|\$|charged|today/i);
    }
  });
});
