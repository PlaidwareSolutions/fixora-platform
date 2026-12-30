'use client';

import type { OpenCustomerConcernListResponse } from '@fixora/api-client';

import { readReportedProblems } from '../../lib/exceptions/exceptions-api';
import { readableCode } from '../../lib/words';
import { When } from '../blocks';
import { ListSection, type ListStatus } from '../exceptions/list-section';
import { shortRef } from '../review/labels';

/**
 * What customers reported about completed work (FIX-HO-014 Part 3's staff read), oldest first and one
 * keyset page at a time. The statement is shown in full (OD-HO-014-01: the full text, each read
 * audited by the server); it is drawn as plain text, never sent anywhere from here and never copied
 * into a complaint. Nothing marks a statement as handled: it is listed until the job is closed
 * (G-HO-014-1), and the section says so.
 */
export function ProblemCards({
  data,
  onOpen,
  openOff,
}: {
  readonly data: OpenCustomerConcernListResponse;
  /** Fills the complaint form with the work order; absent for a person who may not open one. */
  readonly onOpen: ((workOrderId: string) => void) | undefined;
  /** The form is in use (a confirmation or a send), so what it holds must not change under it. */
  readonly openOff: boolean;
}) {
  return (
    <ol className="problems" aria-label="Problems customers reported, oldest first">
      {data.concerns.map((c) => (
        <li key={c.concern_id} data-record={c.concern_id}>
          <div className="problem-head">
            <h3>Work order {shortRef(c.work_order_id)}</h3>
            <span className="chip">{readableCode(c.work_order_state)}</span>
            <span className="help">
              Reported <When iso={c.reported_at} />
            </span>
          </div>
          <p className="statement">{c.statement}</p>
          {onOpen === undefined ? null : (
            <button
              type="button"
              className="secondary"
              disabled={openOff}
              aria-label={`Open a complaint on work order ${shortRef(c.work_order_id)}`}
              onClick={() => {
                onOpen(c.work_order_id);
              }}
            >
              Open a complaint
            </button>
          )}
        </li>
      ))}
    </ol>
  );
}

export function ReportedProblems({
  refreshTick,
  onStatus,
  onOpen,
  openOff,
}: {
  readonly refreshTick: number;
  readonly onStatus: (id: string, status: ListStatus) => void;
  readonly onOpen: ((workOrderId: string) => void) | undefined;
  readonly openOff: boolean;
}) {
  return (
    <ListSection
      id="reported-problems"
      route="/ops/complaints"
      confidential
      title="Problems customers reported"
      about="What customers wrote about completed work, oldest first. Fixora records who reads it."
      reader={readReportedProblems}
      reportName="reported_problems_load_failed"
      refreshTick={refreshTick}
      onStatus={onStatus}
      count={(d) => d.concerns.length}
    >
      {(d) => (
        <>
          <p className="help" data-testid="reported-problems-rule">
            A problem stays on this list until the job itself is closed. Opening a complaint does
            not take it off, and no message is sent to the customer.
          </p>
          {openOff && onOpen !== undefined ? (
            <p className="help" role="status">
              Finish or go back from the complaint you are confirming before you open another.
            </p>
          ) : null}
          <ProblemCards data={d} onOpen={onOpen} openOff={openOff} />
        </>
      )}
    </ListSection>
  );
}
