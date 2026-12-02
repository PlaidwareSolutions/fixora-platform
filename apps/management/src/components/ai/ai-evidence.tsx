'use client';

import type { ModelEvaluationAgreementResponse } from '@fixora/api-client';

import {
  type Evidence,
  UNREAD_TEXT,
  agreementMinimumText,
  agreementRows,
} from '../../lib/ai/evidence';

/**
 * The evidence beside a version set (FIX-MGMT-007 Part 2, D-16 to D-18): the three evaluation
 * figures of that exact set, each the server's answer or the words of why it is withheld. No figure
 * is worked out, compared or coloured here, and a read that failed is said to have failed.
 */

export function AgreementView({
  evidence,
  of,
  testId,
}: {
  readonly evidence: Evidence<ModelEvaluationAgreementResponse>;
  /** Which set the figures are of, for the caption: "the versions running now". */
  readonly of: string;
  readonly testId: string;
}) {
  if (evidence.state === 'unread') {
    return (
      <p className="notice" data-testid={`${testId}-unread`}>
        {UNREAD_TEXT}
        {evidence.reference === undefined ? null : <> Reference: {evidence.reference}.</>}
      </p>
    );
  }
  return (
    <>
      <table data-testid={testId}>
        <caption>Evaluation figures of {of}</caption>
        <thead>
          <tr>
            <th scope="col">What is counted</th>
            <th scope="col">Figure</th>
          </tr>
        </thead>
        <tbody>
          {agreementRows(evidence.data).map((row) => (
            <tr key={row.key} data-figure={row.key}>
              <th scope="row">{row.label}</th>
              <td>{row.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p data-testid={`${testId}-minimum`}>{agreementMinimumText(evidence.data)}</p>
    </>
  );
}
