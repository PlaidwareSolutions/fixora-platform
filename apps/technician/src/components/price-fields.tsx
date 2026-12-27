'use client';

import {
  type AmountProblem,
  type PriceDraft,
  type PriceEntry,
  type PriceView,
  LINE_WORDS,
  PRICE_NOT_FOR_RELEASE,
  amountProblemWords,
  exactAmount,
  formatAmount,
} from '../lib/price-entry';

/**
 * The price parts both scope screens share (FIX-TECH-021 D-6, D-9, D-11). Presentation only: what
 * was understood comes from `readPriceEntry` and what Fixora holds from `readPrice`
 * (`lib/price-entry.ts`); nothing here parses, adds or rounds an amount. Each price card ends with
 * the quiet mark of wording that is not final (OD-W6-12).
 */

export function NotForRelease({ testId }: { readonly testId: string }) {
  return (
    <p className="placeholder" data-status="not-for-release" data-testid={testId}>
      <small>{PRICE_NOT_FOR_RELEASE}</small>
    </p>
  );
}

/** A price as lines and a total: the formatted amount and the exact decimal text beside it. */
export function PriceLines({
  price,
  testId,
}: {
  readonly price: PriceView;
  readonly testId: string;
}) {
  return (
    <dl data-testid={testId}>
      {price.lines.map((line) => (
        <div key={line.kind} data-testid={`${testId}-line`} data-kind={line.kind}>
          <dt>{LINE_WORDS[line.kind]}</dt>
          <dd>
            {formatAmount(line.amount)} <span className="notice">({exactAmount(line.amount)})</span>
          </dd>
        </div>
      ))}
      <div data-testid={`${testId}-total`}>
        <dt>Total</dt>
        <dd>
          <strong>{formatAmount(price.total)}</strong>{' '}
          <span className="notice">({exactAmount(price.total)})</span>
        </dd>
      </div>
    </dl>
  );
}

/** A version's price as Fixora holds it (D-9). */
export function VersionPrice({
  price,
  testId,
}: {
  readonly price: PriceView | null;
  readonly testId: string;
}) {
  if (price === null) {
    return (
      <p className="notice" data-testid={`${testId}-none`}>
        No price is recorded with this version.
      </p>
    );
  }
  return (
    <>
      <p>Price recorded with this version:</p>
      <PriceLines price={price} testId={testId} />
      <NotForRelease testId={`${testId}-not-for-release`} />
    </>
  );
}

function AmountField({
  id,
  helpId,
  label,
  value,
  problem,
  onChange,
}: {
  readonly id: string;
  readonly helpId: string;
  readonly label: string;
  readonly value: string;
  readonly problem: AmountProblem | undefined;
  readonly onChange: (value: string) => void;
}) {
  return (
    <p>
      <label htmlFor={id}>{label}</label>{' '}
      <input
        id={id}
        data-testid={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={value}
        aria-describedby={problem === undefined ? helpId : `${helpId} ${id}-problem`}
        aria-invalid={problem === undefined ? undefined : true}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {problem === undefined ? null : (
        <span id={`${id}-problem`} className="notice" data-testid={`${id}-problem`}>
          {' '}
          {amountProblemWords(problem)}
        </span>
      )}
    </p>
  );
}

/**
 * The two amounts and "What Fixora will receive", read again on every keystroke. Problems are shown
 * once the person has asked to review (`showProblems`), so typing is not interrupted.
 */
export function PriceFields({
  idPrefix,
  draft,
  entry,
  showProblems,
  onChange,
}: {
  readonly idPrefix: string;
  readonly draft: PriceDraft;
  readonly entry: PriceEntry;
  readonly showProblems: boolean;
  readonly onChange: (draft: PriceDraft) => void;
}) {
  if (entry.kind === 'unavailable') {
    return (
      <p data-testid={`${idPrefix}-price-unavailable`}>
        A price cannot be entered on this screen right now, so nothing can be confirmed here.
        Contact your company or Fixora.
      </p>
    );
  }
  const invalid = entry.kind === 'invalid' && showProblems ? entry : undefined;
  return (
    <fieldset data-testid={`${idPrefix}-price`}>
      <legend>Price of the job</legend>
      <p id={`${idPrefix}-price-help`} className="notice">
        Enter the labor and the materials amounts as you agree them on site; at least one. The
        homeowner approves exactly this price. Digits and at most one decimal point; nothing is
        rounded.
      </p>
      <div className="fields">
        <AmountField
          id={`${idPrefix}-labor`}
          helpId={`${idPrefix}-price-help`}
          label={LINE_WORDS.LABOR}
          value={draft.labor}
          problem={invalid?.labor}
          onChange={(labor) => {
            onChange({ ...draft, labor });
          }}
        />
        <AmountField
          id={`${idPrefix}-materials`}
          helpId={`${idPrefix}-price-help`}
          label={LINE_WORDS.MATERIALS}
          value={draft.materials}
          problem={invalid?.materials}
          onChange={(materials) => {
            onChange({ ...draft, materials });
          }}
        />
      </div>
      {invalid?.total === undefined ? null : (
        <p className="notice" data-testid={`${idPrefix}-total-problem`}>
          The total of these amounts is larger than Fixora can record.
        </p>
      )}
      {entry.kind === 'empty' && showProblems ? (
        <p className="notice" data-testid={`${idPrefix}-price-empty`}>
          Enter at least one amount before you review the scope.
        </p>
      ) : null}
      <section
        aria-labelledby={`${idPrefix}-understood-heading`}
        aria-live="polite"
        data-testid={`${idPrefix}-understood`}
      >
        <h4 id={`${idPrefix}-understood-heading`}>What Fixora will receive</h4>
        {entry.kind === 'ready' ? (
          <PriceLines price={entry.view} testId={`${idPrefix}-understood-price`} />
        ) : (
          <p className="notice">Nothing yet: no amount is understood.</p>
        )}
      </section>
      <NotForRelease testId={`${idPrefix}-price-not-for-release`} />
    </fieldset>
  );
}
