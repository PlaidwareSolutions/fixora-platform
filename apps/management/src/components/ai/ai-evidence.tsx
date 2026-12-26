'use client';

import type { AiCostResponse, ModelEvaluationAgreementResponse } from '@fixora/api-client';

import { COST_STANDING_TEXT, COST_UNREAD_TEXT, costWords } from '../../lib/ai/cost';
import {
  type Evidence,
  UNREAD_TEXT,
  agreementMinimumText,
  agreementRows,
} from '../../lib/ai/evidence';
import { TableWrap } from '../common/screen';

/**
 * The evidence beside a version set (FIX-MGMT-007 Part 2, D-16 to D-18): the three evaluation
 * figures of that exact set, each the server's answer or the words of why it is withheld. No figure
 * is worked out, compared or coloured here, and a read that failed is said to have failed. And the
 * month's recorded AI cost beside the monthly ceiling (D-20 to D-22), which is monitored only.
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
      <TableWrap label={`Evaluation figures of ${of}`}>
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
      </TableWrap>
      <p className="help" data-testid={`${testId}-minimum`}>
        {agreementMinimumText(evidence.data)}
      </p>
    </>
  );
}

/** The recorded AI cost of the month beside the ceiling. A statement, with no control. */
export function CostView({ evidence }: { readonly evidence: Evidence<AiCostResponse> }) {
  const words = evidence.state === 'read' ? costWords(evidence.data) : undefined;
  return (
    <section aria-labelledby="ai-cost">
      <h2 id="ai-cost">AI cost this month</h2>
      {words === undefined ? (
        <p className="notice" data-testid="cost-unread">
          {COST_UNREAD_TEXT}
          {evidence.state === 'read' || evidence.reference === undefined ? null : (
            <> Reference: {evidence.reference}.</>
          )}
        </p>
      ) : (
        <>
          <TableWrap label="AI cost this month">
            <table data-testid="cost">
              <caption>Recorded in this environment for {words.period}</caption>
              <thead>
                <tr>
                  <th scope="col">What is summed</th>
                  <th scope="col">Figure</th>
                </tr>
              </thead>
              <tbody>
                {words.rows.map((row) => (
                  <tr key={row.key} data-figure={row.key}>
                    <th scope="row">{row.label}</th>
                    <td>{row.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {words.reached === undefined ? null : (
            <p className="notice" data-testid="cost-reached">
              {words.reached}
            </p>
          )}
          {words.floor === undefined ? null : (
            <p className="notice" data-testid="cost-floor">
              {words.floor}
            </p>
          )}
        </>
      )}
      <details className="more">
        <summary>What this cost is and is not</summary>
        <p data-testid="cost-standing">{COST_STANDING_TEXT}</p>
      </details>
    </section>
  );
}
