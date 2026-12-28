'use client';

import { useEffect, useState } from 'react';

import { CODE_PATTERN, NO_TRADE } from '../../lib/review/bodies';
import { type ReviewDeps, readBookableTrades } from '../../lib/review/review-api';
import { readableCode } from '../../lib/words';
import { CheckedField } from '../checked-field';

/**
 * The bookable trade of a written result (FIX-DIAG-010, amendment A-52): what the household can book
 * comes from here and from nowhere else, and nobody can correct it once the result is published. So
 * the reviewer always answers, and "no trade fits" is an answer of its own, never a field left empty
 * by accident. The list is Supply's. A reviewer who may not read it types the code; the server checks
 * it either way.
 */
export type Trades = readonly string[] | 'unreadable' | undefined;

export function useBookableTrades(deps: ReviewDeps): Trades {
  const [trades, setTrades] = useState<Trades>(undefined);
  useEffect(() => {
    let gone = false;
    void readBookableTrades(deps).then((answer) => {
      if (!gone) setTrades(answer.ok ? answer.data : 'unreadable');
    });
    return () => {
      gone = true;
    };
  }, [deps]);
  return trades;
}

/** Whether the answer can be sent: a trade of the list, a code when there is no list, or "none". */
export function tradeAnswered(trades: Trades, trade: string): boolean {
  if (trade === NO_TRADE) return true;
  if (trades === undefined) return false;
  return trades === 'unreadable' ? CODE_PATTERN.test(trade) : trades.includes(trade);
}

/** Said again before the reviewer confirms, because it cannot be changed afterwards. */
export function tradeStatement(trade: string): string {
  return trade === NO_TRADE
    ? 'You chose no trade, so the household cannot book from this result.'
    : `The household can book a ${readableCode(trade)} visit from this result.`;
}

export function TradeChoice({
  trades,
  trade,
  onChange,
}: {
  readonly trades: Trades;
  readonly trade: string;
  readonly onChange: (trade: string) => void;
}) {
  if (trades === 'unreadable') {
    const none = trade === NO_TRADE;
    return (
      <>
        <CheckedField
          id="result-trade"
          label="Trade the household can book (capital letters, digits, underscore)"
          value={none ? '' : trade}
          invalid={!none && trade !== '' && !CODE_PATTERN.test(trade)}
          error="Use capital letters, digits and underscores only."
          hint="The list of trades could not be read, so type the code. Fixora checks it."
          onChange={onChange}
        />
        <p>
          <label>
            <input
              type="checkbox"
              checked={none}
              onChange={(event) => {
                onChange(event.target.checked ? NO_TRADE : '');
              }}
            />{' '}
            No trade fits: the household cannot book from this result
          </label>
        </p>
      </>
    );
  }
  return (
    <div className="field">
      <label htmlFor="result-trade">Trade the household can book</label>
      <select
        id="result-trade"
        value={trade}
        disabled={trades === undefined}
        aria-describedby="result-trade-hint"
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <option value="">{trades === undefined ? 'Reading the list' : 'Choose one'}</option>
        {(trades ?? []).map((code) => (
          <option key={code} value={code}>
            {readableCode(code)}
          </option>
        ))}
        <option value={NO_TRADE}>No trade fits (the household cannot book)</option>
      </select>
      <p id="result-trade-hint" className="hint">
        It cannot be changed once the result is written.
      </p>
    </div>
  );
}
