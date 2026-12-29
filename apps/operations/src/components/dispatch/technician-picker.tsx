'use client';

import type { TechniciansForRequestResponse } from '@fixora/api-client';
import { useEffect, useRef, useState } from 'react';

import { type DispatchDeps, readTechnicians } from '../../lib/dispatch/dispatch-api';
import type { DispatchRefusal } from '../../lib/dispatch/refusals';
import { useShell } from '../../lib/shell-context';
import { Cell, Loading, Records, RowHead } from '../blocks';
import { shortRef } from '../review/labels';
import { notNowReason } from './labels';

export type TechnicianChoice = TechniciansForRequestResponse['technicians'][number];

function canTake(one: TechnicianChoice): string {
  if (one.eligible_now === 'YES') return 'Yes';
  if (one.eligible_now === 'NO') return `No: ${one.reason_codes.map(notNowReason).join('; ')}`;
  return 'Not known right now';
}

/** The rows of the pages read so far, and what comes after them. */
export function TechnicianChoices({
  list,
  chosen,
  takenOff,
  busy,
  onChoose,
  onMore,
}: {
  readonly list: TechniciansForRequestResponse;
  /** The technician reference in the field. */
  readonly chosen: string;
  readonly takenOff: ReadonlySet<string>;
  readonly busy: boolean;
  readonly onChoose: (one: TechnicianChoice) => void;
  readonly onMore: () => void;
}) {
  const next = list.next_after !== null;
  return (
    <>
      {list.technicians.length === 0 ? (
        <p className="nothing-yet" data-testid="technicians-none">
          {list.limit_reached
            ? 'Fixora could not look at every technician of this trade, and found nobody to show for this area.'
            : 'Fixora knows no active technician for this trade in this area.'}{' '}
          Your own technician record is never listed.
        </p>
      ) : (
        <Records
          label="Technicians for this request"
          caption="Technicians for this trade and area, longest with Fixora first"
          columns={['Company', 'Technician', 'Can take the job now', 'Choose']}
          testId="technicians"
        >
          {list.technicians.map((one) => (
            <tr
              role="row"
              key={one.technician_id}
              data-technician={one.technician_id}
              tabIndex={-1}
            >
              <RowHead>{one.company_name}</RowHead>
              <Cell label="Technician">
                {shortRef(one.technician_id)}
                {takenOff.has(one.technician_id) ? (
                  <span className="row-note"> Taken off this request</span>
                ) : null}
              </Cell>
              <Cell label="Can take the job now">{canTake(one)}</Cell>
              <Cell label="Choose">
                {one.eligible_now === 'NO' ? (
                  'Cannot be chosen'
                ) : one.technician_id === chosen ? (
                  'Chosen'
                ) : (
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`Choose technician ${shortRef(one.technician_id)} of ${one.company_name}`}
                    onClick={() => {
                      onChoose(one);
                    }}
                  >
                    Choose
                  </button>
                )}
              </Cell>
            </tr>
          ))}
        </Records>
      )}
      {next ? (
        <button type="button" className="secondary" disabled={busy} onClick={onMore}>
          Show more technicians
        </button>
      ) : list.limit_reached ? (
        <p className="hint" data-testid="technicians-limit">
          There may be more technicians than this list can show. You can still assign one by the
          full reference.
        </p>
      ) : null}
    </>
  );
}

/** The list to choose a technician from. Nothing is read before a person asks for it. */
export function TechnicianPicker({
  deps,
  requestId,
  onAsk,
  onRefusal,
  chosen,
  takenOff,
  onChoose,
}: {
  readonly deps: DispatchDeps;
  readonly requestId: string;
  /** The list is asked for: an earlier refusal goes away. */
  readonly onAsk: () => void;
  readonly onRefusal: (refusal: DispatchRefusal) => void;
  readonly chosen: string;
  readonly takenOff: ReadonlySet<string>;
  readonly onChoose: (one: TechnicianChoice) => void;
}) {
  const { degraded, staleLists, readingAgain } = useShell();
  const [list, setList] = useState<TechniciansForRequestResponse | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // an answer that arrives after this form is gone belongs to nothing on the screen
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  // after "Show more" the reader goes on at the first new row: the button they pressed may be gone
  const rows = useRef<HTMLDivElement>(null);
  const goTo = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (goTo.current === undefined) return;
    rows.current?.querySelector<HTMLElement>(`[data-technician="${goTo.current}"]`)?.focus();
    goTo.current = undefined;
  }, [list]);
  const off = busy || degraded !== undefined || staleLists === true || readingAgain === true;
  const read = async (after?: string): Promise<void> => {
    const more = after !== undefined;
    setBusy(true);
    onAsk();
    let result = await readTechnicians(deps, requestId, after);
    // the last technician of the page before is no longer on the list: start again
    if (!result.ok && after !== undefined && result.refusal.id === 'write_rejected') {
      result = await readTechnicians(deps, requestId);
      after = undefined;
    }
    if (!shown.current) return;
    setBusy(false);
    if (!result.ok) {
      onRefusal(result.refusal);
      return;
    }
    const { data } = result;
    goTo.current = more ? data.technicians[0]?.technician_id : undefined;
    setList((before) =>
      after === undefined || before === undefined
        ? data
        : { ...data, technicians: [...before.technicians, ...data.technicians] },
    );
  };
  return (
    <div data-testid="technician-picker" ref={rows}>
      <button
        type="button"
        className="secondary"
        disabled={off}
        onClick={() => {
          void read();
        }}
      >
        {list === undefined ? 'Show technicians for this job' : 'Read the list again'}
      </button>
      {busy ? <Loading>Checking who can take the job.</Loading> : null}
      {list === undefined ? null : (
        <TechnicianChoices
          list={list}
          chosen={chosen}
          takenOff={takenOff}
          busy={off}
          onChoose={onChoose}
          onMore={() => {
            void read(list.next_after ?? undefined);
          }}
        />
      )}
    </div>
  );
}
