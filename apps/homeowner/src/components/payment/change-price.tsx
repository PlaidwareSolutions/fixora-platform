import type { Money } from '@fixora/money';

import { type PriceView, describePriceChange, formatAmount } from '../../lib/payment/money';

/**
 * The prices on the homeowner's change page (FIX-HO-022 D-4, D-5): the price of each scope version
 * under its words, and one sentence that says which way the change moves the total and by how much.
 * Every amount is the server's, formatted by the money module; nothing is computed here. The words
 * are placeholders (the page marks the answer wording "not for release"; counsel confirms it).
 */
const LINE_WORDS = Object.freeze({ LABOR: 'Labor', MATERIALS: 'Materials' });

/** The id of the sentence in the confirm state: the confirm control is described by it. */
export const SENTENCE_ID = 'confirm-price-change';

const LIST_NAMES = Object.freeze({
  base: 'Price of the scope approved now',
  proposed: 'Price of the scope the change proposes',
});

export const CHANGE_PRICE_WORDS = Object.freeze({
  /** The scope the person approved, and the one a change only proposes: nobody agreed to that total yet. */
  total: { base: 'Total confirmed by your technician', proposed: 'Total the change proposes' },
  noPrice: 'No price is shown to you here for this scope.',
  higher: (by: string) => `Approving this change raises the total by ${by}.`,
  lower: (by: string) => `Approving this change lowers the total by ${by}.`,
  same: 'Approving this change leaves the total as it is.',
  noChange: 'The change to the total is not shown to you here.',
});

/** The price of one scope version (`which` names it in the test ids: `base` or `proposed`). */
export function VersionPrice({
  value: price,
  which,
}: {
  readonly value: PriceView | null;
  readonly which: 'base' | 'proposed';
}) {
  if (price === null) {
    return <p data-testid={`change-${which}-no-price`}>{CHANGE_PRICE_WORDS.noPrice}</p>;
  }
  return (
    <dl data-testid={`change-${which}-price`} aria-label={LIST_NAMES[which]}>
      {price.lines.map((line) => (
        <div key={line.kind}>
          <dt>{LINE_WORDS[line.kind]}</dt>
          <dd data-testid={`change-${which}-price-${line.kind.toLowerCase()}`}>
            {formatAmount(line.amount)}
          </dd>
        </div>
      ))}
      <div>
        <dt>{CHANGE_PRICE_WORDS.total[which]}</dt>
        <dd data-testid={`change-${which}-price-total`}>{formatAmount(price.total)}</dd>
      </div>
    </dl>
  );
}

/** The sentence of the change between the two totals; `where` keeps the two copies' test ids apart. */
export function ChangePriceStatement({
  change,
  where,
}: {
  readonly change: Money | null;
  readonly where: 'change' | 'confirm';
}) {
  const testId = where === 'confirm' ? SENTENCE_ID : `${where}-price-change`;
  if (change === null) {
    return (
      <p id={testId} data-testid={testId} data-direction="unknown">
        {CHANGE_PRICE_WORDS.noChange}
      </p>
    );
  }
  const view = describePriceChange(change);
  return (
    <p id={testId} data-testid={testId} data-direction={view.direction}>
      {view.direction === 'same'
        ? CHANGE_PRICE_WORDS.same
        : CHANGE_PRICE_WORDS[view.direction](view.by)}
    </p>
  );
}
