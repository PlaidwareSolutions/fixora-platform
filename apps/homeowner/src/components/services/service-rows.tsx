import Link from 'next/link';

import { caseStatusLabel } from '../../lib/diagnose/outcome';
import { formatInstant } from '../../lib/property-dashboard/time';
import { ROUTES } from '../../lib/routes';
import type { ServiceRow } from '../../lib/services/load';
import { statusWords, tradeName } from '../../lib/services/words';
import { windowLabel } from '../booking/booking-views';

/** A row's when: the visit's arrival window, else the request's last change, else the case's start. */
export function whenText(row: ServiceRow): string {
  if (row.kind === 'case') return `Started ${formatInstant(row.at, row.home.zone)}`;
  if (row.standing === 'open' && row.visit === 'scheduled' && row.window !== undefined) {
    return windowLabel(row.window, row.windowZone);
  }
  return `Updated ${formatInstant(row.at, row.home.zone)}`;
}

const KNOWN_CASE_STATUS = new Set(['SUBMITTED', 'CUSTOMER_DECISION']);

/**
 * What a problem with no request yet is called. The list holds the problems of the whole household, so
 * it is not said who described it.
 */
const caseTitle = (status: string): string =>
  status === 'DRAFT' ? 'Problem not sent yet' : 'Problem reported';

/** What a row says of a case with no request yet: that it is open, and the server's status. */
const caseWords = (status: string): string =>
  status === 'DRAFT'
    ? 'Open it to finish'
    : KNOWN_CASE_STATUS.has(status)
      ? caseStatusLabel(status)
      : 'See progress';

/**
 * The rows of the design's Services list: trade, status, date, and the home when the person has
 * several. A case with no request yet says only that it is open: what happens with it is the
 * progress page's, in the server's own words (FIX-HO-006 D7).
 */
export function ServiceRows({
  rows,
  showHome,
}: {
  readonly rows: readonly ServiceRow[];
  readonly showHome: boolean;
}) {
  return (
    <ul className="service-rows">
      {rows.map((row) => (
        <li key={row.key}>
          <Link
            href={
              row.kind === 'case'
                ? ROUTES.diagnoseStatus(row.caseId)
                : ROUTES.diagnoseRequest(row.requestId)
            }
            data-testid="service-row"
            data-kind={row.kind}
          >
            <span className="row-text">
              <strong>
                {row.kind === 'case' ? caseTitle(row.status) : tradeName(row.tradeCode)}
              </strong>
              <span
                className={
                  row.kind === 'request' && row.standing === 'ended'
                    ? 'row-status ended'
                    : 'row-status'
                }
              >
                {row.kind === 'request' ? statusWords(row) : caseWords(row.status)}
              </span>
              <span className="row-when">{whenText(row)}</span>
              {showHome ? <span className="row-when">{row.home.address}</span> : null}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The same words for an open case of the home a diagnosis is started for (the start screen). */
export function OpenCaseText({
  item,
  zone,
}: {
  readonly item: { readonly status: string; readonly created_at: string };
  readonly zone: string | null | undefined;
}) {
  return (
    <span className="row-text">
      <strong>{caseTitle(item.status)}</strong>
      <span className="row-status">{caseWords(item.status)}</span>
      <span className="row-when">Started {formatInstant(item.created_at, zone)}</span>
    </span>
  );
}
