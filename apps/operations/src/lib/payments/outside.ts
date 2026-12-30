import type { SettleReconciliationItemOutsideRequest } from '@fixora/api-client';

/**
 * An alert that money may be in the wrong place (FIX-COM-005 box 4): one person cannot close it. When nothing in
 * Fixora settles it, one person states how it ended at the provider and another confirms.
 */
export type Finding = NonNullable<SettleReconciliationItemOutsideRequest['finding']>;

/** What staff read beside each finding, and what everybody reads once it is stated. */
export const FINDING: Readonly<Record<Finding, string>> = Object.freeze({
  EXTRA_MONEY_CAME_BACK: 'The extra money came back to Fixora',
  REPORT_WAS_WRONG: 'The report was wrong: the provider’s own record agrees with Fixora',
  BELONGS_TO_OTHER_RECORD: 'It belongs to another job or payment, and it is recorded there',
  HOLD_ENDED_AT_PROVIDER: 'The card hold ended at the provider, and nothing was charged',
  SETTLED_WITH_THE_PERSON: 'It was settled with the customer or company it concerns',
  FOR_ANOTHER_PURPOSE: 'It was made for something else, and nobody’s money is missing',
});

export const isFinding = (value: string): value is Finding => Object.hasOwn(FINDING, value);

/** A finding of a newer server is still shown, so that nobody confirms what they cannot read. */
export const findingInWords = (finding: string): string | undefined =>
  isFinding(finding) ? FINDING[finding] : undefined;
