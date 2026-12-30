'use client';

import type { TechniciansForRequestResponse } from '@fixora/api-client';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { type DispatchDeps, readTechnicians } from '../../lib/dispatch/dispatch-api';
import type { DispatchRefusal } from '../../lib/dispatch/refusals';
import { useShell } from '../../lib/shell-context';
import { takeFocus } from '../../lib/use-confirm-focus';
import { Cell, Loading, Records, RowHead } from '../blocks';
import { shortRef } from '../review/labels';
import { notNowReason } from './labels';

export type TechnicianChoice = TechniciansForRequestResponse['technicians'][number];

const reasons = (one: TechnicianChoice): string => one.reason_codes.map(notNowReason).join('; ');

function canTake(one: TechnicianChoice): string {
  if (one.eligible_now === 'YES') return 'Yes';
  if (one.eligible_now === 'NO') return reasons(one) === '' ? 'No' : `No: ${reasons(one)}`;
  return 'Not known right now';
}

/** What the list says against the chosen one: the reference of anybody on it can be typed. */
export function chosenNote(one: TechnicianChoice): string {
  if (one.eligible_now === 'YES') return '';
  if (one.eligible_now === 'UNKNOWN')
    return ' Whether they can take the job is not known right now.';
  return ` They cannot take the job now${reasons(one) === '' ? '' : `: ${reasons(one)}`}.`;
}

/** The technicians Fixora refused for this request after the list was read, with its reasons. */
export type RefusedSince = ReadonlyMap<string, TechnicianChoice['reason_codes']>;

/** What is still newer than the list once these technicians have been read again. */
export function readSince(
  refused: RefusedSince,
  technicians: readonly TechnicianChoice[],
): RefusedSince {
  const now = new Set(technicians.map((one) => one.technician_id));
  return new Map([...refused].filter(([id]) => !now.has(id)));
}

/** The list with what an assignment has told since: it was right when it was read. */
export const withRefused = (
  list: TechniciansForRequestResponse,
  refused: RefusedSince,
): TechniciansForRequestResponse => ({
  ...list,
  technicians: list.technicians.map((one) => {
    const reason_codes = refused.get(one.technician_id);
    return reason_codes === undefined ? one : { ...one, eligible_now: 'NO', reason_codes };
  }),
});

/** G-FUL-002-3: without it a customer could be told that nobody is available. */
const OWN_TIE = ' This may be because of your own connection to the job. Ask another staff member.';

/** How many are listed, and how many of them can take the job: said when the list arrives. */
export function howMany(list: TechniciansForRequestResponse): string {
  const counted = (answer: TechnicianChoice['eligible_now']): number =>
    list.technicians.filter((one) => one.eligible_now === answer).length;
  const yes = counted('YES');
  const unknown = counted('UNKNOWN');
  // "nobody" only when everybody was read and each answer is a clear no
  const all = list.next_after === null && !list.limit_reached;
  const none = unknown === 0 && all ? 'nobody' : 'none confirmed so far';
  // the rules exclude everybody: then it may be the reader who has a tie, and others can still be sent
  const byRule =
    list.technicians.length > 0 &&
    list.technicians.every(
      (one) => one.eligible_now === 'NO' && one.reason_codes.includes('POLICY'),
    );
  return `Listed${list.next_after === null ? '' : ' so far'}: ${String(list.technicians.length)}. Can take the job now: ${yes === 0 ? none : String(yes)}.${unknown === 0 ? '' : ` Not known right now: ${String(unknown)}.`}${byRule ? OWN_TIE : ''}`;
}

/** Why nobody can take the job: each reason of the list, with how many technicians it holds for. */
export function whyNobody(list: TechniciansForRequestResponse): string[] {
  const counted = new Map<string, number>();
  for (const code of list.technicians.flatMap((one) => one.reason_codes)) {
    counted.set(code, (counted.get(code) ?? 0) + 1);
  }
  return [...counted]
    .sort(([, one], [, other]) => other - one)
    .map(([code, n]) => `${notNowReason(code)} (${String(n)})`);
}

/** Every page is read, the list was not cut at its limit, and the answer for each technician is no. */
const nobodyFits = (list: TechniciansForRequestResponse): boolean =>
  list.next_after === null &&
  !list.limit_reached &&
  list.technicians.every((one) => one.eligible_now === 'NO');

/** What a person can do here when nobody can take the job. No runbook has a further step yet. */
function NobodyFits({ list }: { readonly list: TechniciansForRequestResponse }) {
  const why = whyNobody(list);
  return (
    <div data-testid="technicians-nobody">
      {list.technicians.length === 0 ? null : (
        <p>Nobody on this list can take the job at the moment.</p>
      )}
      {why.length === 0 ? null : (
        <>
          <p>Why, with the number of technicians (one can have more than one reason):</p>
          <ul className="plain-rows">
            {why.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </>
      )}
      <p>
        What you can do: read the list again later, because it can change. If still nobody can take
        the job, tell your lead.
      </p>
    </div>
  );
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
      ) : null}
      {nobodyFits(list) ? <NobodyFits list={list} /> : null}
      {list.technicians.length === 0 ? null : (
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
  answer,
  chosen,
  takenOff,
  refused,
  onRead,
  onChoose,
}: {
  readonly deps: DispatchDeps;
  readonly requestId: string;
  /** The list is asked for: an earlier refusal goes away. */
  readonly onAsk: () => void;
  readonly onRefusal: (refusal: DispatchRefusal) => void;
  /** The refusal of the last read, shown by the button that asked for it. */
  readonly answer?: ReactNode;
  readonly chosen: string;
  readonly takenOff: ReadonlySet<string>;
  readonly refused: RefusedSince;
  /** These were read now, so what was refused before is in their answer. */
  readonly onRead: (technicians: readonly TechnicianChoice[]) => void;
  readonly onChoose: (one: TechnicianChoice) => void;
}) {
  const { degraded, staleLists, readingAgain } = useShell();
  const [asRead, setList] = useState<TechniciansForRequestResponse | undefined>(undefined);
  const list = asRead === undefined ? undefined : withRefused(asRead, refused);
  const [busy, setBusy] = useState(false);
  const [folded, setFolded] = useState(false);
  const [askedMore, setAskedMore] = useState(false);
  // an answer that arrives after this form is gone belongs to nothing on the screen
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  // after "Show more" the reader goes on at the first new row: the button they pressed may be gone;
  // after "Choose someone else", at the one chosen before
  const rows = useRef<HTMLDivElement>(null);
  const goTo = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const next = goTo.current;
    goTo.current = undefined;
    if (next === undefined) return;
    // who went on to a field while the page was read stays there: the count of the list is announced
    const at = document.activeElement;
    if (at?.matches('input, select, textarea') === true && rows.current?.contains(at) !== true)
      return;
    rows.current?.querySelector<HTMLElement>(`[data-technician="${next}"]`)?.focus();
  }, [asRead, folded]);
  const off = busy || degraded !== undefined || staleLists === true || readingAgain === true;
  const read = async (after?: string): Promise<void> => {
    const more = after !== undefined;
    setBusy(true);
    setAskedMore(more);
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
    onRead(data.technicians);
    goTo.current = more ? data.technicians[0]?.technician_id : undefined;
    setList((before) =>
      after === undefined || before === undefined
        ? data
        : { ...data, technicians: [...before.technicians, ...data.technicians] },
    );
  };
  // the choice is made: the long list makes way for it, and what comes next is right below
  const here = list?.technicians.find((one) => one.technician_id === chosen);
  const answerAtEnd = askedMore && list !== undefined && list.next_after !== null;
  return (
    <div className="wide picker" data-testid="technician-picker" ref={rows}>
      {list !== undefined && folded ? (
        <>
          {here === undefined ? null : (
            <p ref={takeFocus} tabIndex={-1} data-testid="technician-chosen">
              Chosen: technician {shortRef(here.technician_id)} of {here.company_name}.
              {chosenNote(here)}
            </p>
          )}
          <button
            type="button"
            className="secondary"
            onClick={() => {
              goTo.current = here?.technician_id ?? list.technicians[0]?.technician_id;
              setFolded(false);
            }}
          >
            {here === undefined ? 'Choose from the list' : 'Choose someone else'}
          </button>
          {answer}
        </>
      ) : (
        <>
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
          {answerAtEnd ? null : answer}
          <div role="status">
            {list === undefined || list.technicians.length === 0 ? null : (
              <p className="hint" data-testid="technicians-count">
                {howMany(list)}
              </p>
            )}
          </div>
          {list === undefined ? null : (
            <TechnicianChoices
              list={list}
              chosen={chosen}
              takenOff={takenOff}
              busy={off}
              onChoose={(one) => {
                onChoose(one);
                setFolded(true);
              }}
              onMore={() => {
                void read(list.next_after ?? undefined);
              }}
            />
          )}
          {answerAtEnd ? answer : null}
        </>
      )}
    </div>
  );
}
