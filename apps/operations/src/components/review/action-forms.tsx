'use client';

import type { HumanReviewQueueEntry } from '@fixora/api-client';
import type { DraftStore } from '@fixora/staff-shell';
import { type ReactNode, useState } from 'react';

import { useServices } from '../../lib/app-context';
import {
  CODE_PATTERN,
  CODE_RULE,
  MAX_NOTE_LENGTH,
  guidanceVersionOf,
} from '../../lib/review/bodies';
import { type Refusal, type ReviewStep, reviewRefusal } from '../../lib/review/refusals';
import {
  type ReviewDeps,
  closeReview,
  completeReview,
  concludeReview,
  startReview,
} from '../../lib/review/review-api';
import {
  type ActionReportNames,
  type ActionResult,
  REVIEW_COMPLETED_REPORTS,
  useAction,
} from '../../lib/review/use-action';
import { useDraft } from '../../lib/review/use-draft';
import { CheckedField } from '../checked-field';
import { ActionPanel } from './action-panel';
import { afterStep } from './labels';
import { TradeChoice, tradeAnswered, tradeStatement, useBookableTrades } from './trade-choice';

/**
 * The forms of the reviewer commands (FIX-OPSW-005 D3 to D6, D11, D12). Each form is rendered only
 * for the offer the server's own fields allow. The text is held in the in-memory draft store, so it
 * survives a removed shell; the fields hold the shape the contract requires and nothing else, and no
 * text is filtered here (the server refuses a figure or a do-it-yourself outcome).
 */

export interface ActionProps {
  readonly entry: HumanReviewQueueEntry;
  readonly deps: ReviewDeps;
  /** The action ended the review: the message to show in its place. */
  readonly onDone: (message: string) => void;
  /** Read the lists again (the server's answer says the case is not as the screen showed). */
  readonly onRefetch: () => void;
  /** A refusal that replaces the screen (the second factor). */
  readonly onBlock: (refusal: Refusal) => void;
  /** The server's last refusal, shown by the workbench; `undefined` clears it. */
  readonly onNotice: (refusal: Refusal | undefined) => void;
  readonly onSend: (last: LastSend | undefined) => void;
}

/** The last command of this page: whether its answer is still awaited, and the same request once more. */
export interface LastSend {
  readonly running: boolean;
  /** The command, by the name its report uses. */
  readonly command: string;
  /** Sends the same body under the same key: what was applied is answered, not applied twice. */
  readonly again: () => void;
}

/** One command of the page. The workbench knows of it, because the form may be gone when it answers. */
function useReviewAction(
  props: ActionProps,
  names?: ActionReportNames,
  step: ReviewStep = 'decide',
) {
  const action = useAction(names);
  // a step opened on an earlier version of the case ends; the form stays, so the focus and the text do too
  const { case_version: version } = props.entry;
  const [openedAt, setOpenedAt] = useState(version);
  if (openedAt !== version && !action.busy) {
    setOpenedAt(version);
    action.setConfirming(false);
  }
  function run<T>(
    name: string,
    call: () => Promise<ActionResult<T>>,
    { onOk }: { readonly onOk: (data: T, replayed: boolean) => void },
  ): void {
    const again = (): void => {
      props.onNotice(undefined);
      props.onSend({ running: true, command: name, again });
      void action.run(name, call, {
        onOk: (data, replayed) => {
          props.onSend(undefined);
          onOk(data, replayed);
        },
        onRefusal: (answer) => {
          const refusal = reviewRefusal(answer, step);
          props.onSend({ running: false, command: name, again });
          props.onNotice(refusal);
          if (refusal.effect === 'second_factor') props.onBlock(refusal);
          else if (refusal.effect === 'refetch') props.onRefetch();
        },
      });
    };
    again();
  }
  return { ...action, run };
}

const scope = (entry: HumanReviewQueueEntry): string => `review-${entry.review_id}`;

/** The text fields of the forms, by the name each is kept under. */
const TEXT_FIELDS = [
  'guidance-id',
  'guidance-version',
  'code',
  'scope',
  'conclude-notes',
  'send-back-notes',
  'complete-notes',
] as const;

/** Whether the person typed something for this review that is still kept. */
export const hasTyped = (drafts: Pick<DraftStore, 'get'>, reviewId: string): boolean =>
  TEXT_FIELDS.some((field) => (drafts.get(`review-${reviewId}:${field}`) ?? '').trim() !== '');

/** A field the button waits for: what it is called, whether it is empty, whether it can be used. */
type Awaited = readonly [name: string, empty: boolean, usable: boolean];

/** What the button waits for, in words; nothing when it waits for nothing. */
const stillMissing = (...fields: readonly Awaited[]): string | undefined => {
  const waiting = fields.filter(([, , usable]) => !usable);
  const names = (empty: boolean): string =>
    waiting
      .filter((field) => field[1] === empty)
      .map(([name]) => name)
      .join(' and ');
  const said = [
    names(true) === '' ? undefined : `fill in: ${names(true)}`,
    names(false) === '' ? undefined : `correct: ${names(false)}`,
  ].filter((part) => part !== undefined);
  return said.length === 0 ? undefined : `To go on, ${said.join('; ')}.`;
};

const applied = (replayed: boolean): string =>
  replayed ? ' This request had already been applied; nothing was applied twice.' : '';

export function StartAction(props: ActionProps) {
  const { entry, deps } = props;
  const action = useReviewAction(props);
  return (
    <ActionPanel
      id="start"
      title="Start review"
      statement="Starting names you as the reviewer of this review. Only you can then close or conclude it. Do not start it if you asked for this case or belong to its household: Fixora refuses that, and another reviewer must take it."
      valid
      action={action}
      onConfirm={() => {
        action.run('start', () => startReview(deps, entry.review_id, entry.case_version), {
          onOk: () => {
            props.onRefetch();
          },
        });
      }}
    />
  );
}

const TAKE_OVER_TITLE = 'Take over from a reviewer who may not review this case';

/**
 * A review another person started, when that person may not review the case (Diagnosis amendment
 * A-57). The queue read does not say whether they may, so the panel says the condition and the server
 * decides: for a reviewer who may, nothing changes and the refusal reads the list again. It is the
 * start operation, sent on a review under way.
 */
export function TakeOverAction(props: ActionProps) {
  const { entry, deps } = props;
  const action = useReviewAction(props, undefined, 'take_over');
  return (
    <ActionPanel
      id="take-over"
      title={TAKE_OVER_TITLE}
      statement="Fixora now checks whether the reviewer who started this review may review the case. If they may, nothing changes and the review stays with them. If they may not, you become its reviewer, and the change is recorded with both names."
      valid
      action={action}
      onConfirm={() => {
        action.run('start', () => startReview(deps, entry.review_id, entry.case_version), {
          onOk: () => {
            props.onRefetch();
          },
        });
      }}
    >
      <p>
        You normally do nothing here: a review stays with the reviewer who started it, also when it
        takes long. Use this only when that reviewer asked for the case or belongs to its household,
        so that they may not review it. If they asked you to close the case for safety, do it now.
      </p>
    </ActionPanel>
  );
}

/**
 * What a safety close does, said before it is confirmed. For a refused or escalated case it is the
 * ending the founder decided. For a case held for a person the close is available, but with no safety
 * concern recorded it still gives the household the safety-stop notice and records a safety escalation
 * outcome (FIX-HO-006 status view; closure basis "safety check not allowed"; event
 * DIAGNOSTIC_CASE_SAFETY_CLOSED). What the household should read for it is an open question
 * (OD-OPSW-005-03, hand-off H-13f); no wording is invented here.
 */
export function closeStatement(heldForPerson: boolean): string {
  return heldForPerson
    ? 'This case is held for a person; it was not refused and no safety escalation is recorded for it. Closing it with safety guidance stops the case: the household will see the safety-stop notice (the one shown when the safety check did not allow a case to continue), the review is recorded with the outcome safety escalation and the closure basis safety check not allowed, and a safety-closed event is published. The household receives no result. The request carries the guidance reference you name and no text. This cannot be undone.'
    : 'This closes the case with the approved safety guidance you name. The household receives no result and sees the safety-stop notice. The request carries the guidance reference you name and no text. This cannot be undone.';
}

export function SafetyCloseAction(props: ActionProps & { readonly heldForPerson?: boolean }) {
  const { entry, deps } = props;
  const action = useReviewAction(props, REVIEW_COMPLETED_REPORTS, 'safety_close');
  const [guidanceId, setGuidanceId] = useDraft(`${scope(entry)}:guidance-id`);
  const [guidanceVersion, setGuidanceVersion] = useDraft(`${scope(entry)}:guidance-version`);
  const version = guidanceVersionOf(guidanceVersion);
  return (
    <ActionPanel
      id="safety-close"
      title="Close with safety guidance"
      review="Close the case for safety"
      missing={stillMissing(
        ['the guidance reference', guidanceId === '', CODE_PATTERN.test(guidanceId)],
        ['the guidance version', guidanceVersion === '', version !== undefined],
      )}
      statement={closeStatement(props.heldForPerson === true)}
      valid={CODE_PATTERN.test(guidanceId) && version !== undefined}
      action={action}
      onConfirm={() => {
        if (version === undefined) return;
        action.run(
          'safety_close',
          () =>
            closeReview(deps, entry.review_id, {
              expectedVersion: entry.case_version,
              guidanceId,
              guidanceVersion: version,
            }),
          {
            onOk: (data, replayed) => {
              props.onDone(`The case is closed.${afterStep(data.status)}${applied(replayed)}`);
            },
          },
        );
      }}
    >
      <p>
        The approved list cannot be shown here: type the reference your engineering lead gave you. A
        reference that is not approved is refused.
      </p>
      <CheckedField
        id="guidance-id"
        label="Guidance reference (capital letters, digits, underscore)"
        value={guidanceId}
        invalid={guidanceId !== '' && !CODE_PATTERN.test(guidanceId)}
        error={CODE_RULE}
        onChange={setGuidanceId}
      />
      <CheckedField
        id="guidance-version"
        label="Guidance version (a whole number)"
        value={guidanceVersion}
        numeric
        invalid={guidanceVersion !== '' && version === undefined}
        error="Enter a whole number, 1 or higher."
        onChange={setGuidanceVersion}
      />
    </ActionPanel>
  );
}

export function ConcludeAction(props: ActionProps) {
  const { entry, deps } = props;
  const { settings } = useServices();
  const action = useReviewAction(props, REVIEW_COMPLETED_REPORTS);
  const [code, setCode] = useDraft(`${scope(entry)}:code`);
  const [trade, setTrade] = useDraft(`${scope(entry)}:trade`);
  const trades = useBookableTrades(deps);
  const [summary, setSummary] = useDraft(`${scope(entry)}:scope`);
  const [notes, setNotes] = useDraft(`${scope(entry)}:conclude-notes`);
  // presentation only: a production composition refuses scope content, and the server decides
  const showScope = settings.appEnv !== 'production';
  return (
    <ActionPanel
      id="conclude"
      title="Write the result"
      review="Review the result"
      missing={stillMissing(
        ['the recommendation code', code === '', CODE_PATTERN.test(code)],
        // a kept answer waits for the list too: nothing in it is known to be wrong before that
        [
          'the trade the household can book',
          trade === '' || trades === undefined,
          tradeAnswered(trades, trade),
        ],
      )}
      statement={`The household will see a preliminary result that a person wrote. It is not confirmed by a technician and carries no price. ${tradeStatement(trade)} This cannot be undone.`}
      valid={
        CODE_PATTERN.test(code) && tradeAnswered(trades, trade) && notes.length <= MAX_NOTE_LENGTH
      }
      action={action}
      onConfirm={() => {
        action.run(
          'conclude',
          () =>
            concludeReview(deps, entry.review_id, {
              expectedVersion: entry.case_version,
              code,
              trade,
              scopeSummary: showScope ? summary : '',
              notes,
            }),
          {
            onOk: (data, replayed) => {
              props.onDone(`The result was recorded.${afterStep(data.status)}${applied(replayed)}`);
            },
          },
        );
      }}
    >
      <p data-testid="result-duty">
        A result must not tell the household to do the repair themselves, and it must carry no
        price, range or estimate figure. There is no field for either; Fixora refuses both.
      </p>
      <p>
        Type the recommendation code your engineering lead gave you. The approved list cannot be
        shown here; a code that is not approved is refused for invited users.
      </p>
      <CheckedField
        id="rec-code"
        label="Recommendation code (capital letters, digits, underscore)"
        value={code}
        invalid={code !== '' && !CODE_PATTERN.test(code)}
        error={CODE_RULE}
        onChange={setCode}
      />
      <TradeChoice trades={trades} trade={trade} onChange={setTrade} />
      {showScope ? (
        <>
          <div className="field wide">
            <label htmlFor="scope-summary">Scope note for the household (optional)</label>
            <textarea
              id="scope-summary"
              value={summary}
              rows={3}
              onChange={(event) => {
                setSummary(event.target.value);
              }}
            />
          </div>
        </>
      ) : null}
      <div className="field wide">
        <label htmlFor="conclude-notes">
          Private note (optional, never shown to the household)
        </label>
        <textarea
          id="conclude-notes"
          value={notes}
          rows={3}
          maxLength={MAX_NOTE_LENGTH}
          onChange={(event) => {
            setNotes(event.target.value);
          }}
        />
      </div>
    </ActionPanel>
  );
}

/** How often the case went back to the household, in words. */
const timesSentBack = (times: number): string =>
  times === 0
    ? 'It has not been sent back yet.'
    : times === 1
      ? 'It has been sent back once already.'
      : `It has been sent back ${String(times)} times already.`;

/**
 * An action that ends the review another way than the one above it, folded so that it is not pressed
 * by mistake. Something begun in it is never hidden: it is open when typed text is kept, and when its
 * command was the last one of this page, also after the code screen or when the review changed
 * meanwhile. It opens by itself when it becomes the way on.
 */
export function OtherWay({
  entry,
  summary,
  fields,
  used,
  wayOn = false,
  children,
}: {
  readonly entry: HumanReviewQueueEntry;
  readonly summary: string;
  readonly fields: readonly (typeof TEXT_FIELDS)[number][];
  /** Its command was the last one sent from this page. */
  readonly used: boolean;
  /** Nothing above it can be done: there is no other action for it to be mistaken for. */
  readonly wayOn?: boolean;
  readonly children: ReactNode;
}) {
  const { drafts } = useServices();
  const [open, setOpen] = useState(
    () =>
      wayOn ||
      used ||
      fields.some((field) => (drafts.get(`${scope(entry)}:${field}`) ?? '').trim() !== ''),
  );
  const [wasWayOn, setWasWayOn] = useState(wayOn);
  if (wayOn !== wasWayOn) {
    setWasWayOn(wayOn);
    if (wayOn) setOpen(true);
  }
  return (
    <details
      className="fold"
      data-only={wayOn ? '' : undefined}
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

export function SendBackAction(props: ActionProps) {
  const { entry, deps } = props;
  const action = useReviewAction(props, REVIEW_COMPLETED_REPORTS);
  const [notes, setNotes] = useDraft(`${scope(entry)}:send-back-notes`);
  return (
    <ActionPanel
      id="send-back"
      title="Send back for more evidence"
      review="Send back to the household"
      statement={`The case goes back to the household for more evidence, and the safety check runs again at the next submit. ${timesSentBack(entry.evidence_returns_used)} Fixora refuses a return beyond its limit. This cannot be undone.`}
      valid={notes.length <= MAX_NOTE_LENGTH}
      action={action}
      onConfirm={() => {
        action.run(
          'send_back',
          () =>
            completeReview(deps, entry.review_id, {
              expectedVersion: entry.case_version,
              outcome: 'MORE_EVIDENCE_REQUIRED',
              notes,
            }),
          {
            onOk: (_data, replayed) => {
              props.onDone(`The case was sent back for more evidence.${applied(replayed)}`);
            },
          },
        );
      }}
    >
      <p>
        {timesSentBack(entry.evidence_returns_used)} Fixora allows only so many returns and refuses
        one more.
      </p>
      <div className="field wide">
        <label htmlFor="send-back-notes">
          Private note (optional, never shown to the household)
        </label>
        <textarea
          id="send-back-notes"
          value={notes}
          rows={3}
          maxLength={MAX_NOTE_LENGTH}
          onChange={(event) => {
            setNotes(event.target.value);
          }}
        />
      </div>
    </ActionPanel>
  );
}

export function CompleteAction(props: ActionProps) {
  const { entry, deps } = props;
  const action = useReviewAction(props, REVIEW_COMPLETED_REPORTS);
  const [notes, setNotes] = useDraft(`${scope(entry)}:complete-notes`);
  return (
    <ActionPanel
      id="complete"
      title="Complete as result ready"
      review="Complete the review"
      statement="The review ends with the outcome result ready and the case moves to result ready. Whether the household then sees a result depends on the result being published; this action writes none. This cannot be undone."
      valid={notes.length <= MAX_NOTE_LENGTH}
      action={action}
      onConfirm={() => {
        action.run(
          'complete',
          () =>
            completeReview(deps, entry.review_id, {
              expectedVersion: entry.case_version,
              outcome: 'RESULT_READY',
              notes,
            }),
          {
            onOk: (_data, replayed) => {
              props.onDone(`The review was completed as result ready.${applied(replayed)}`);
            },
          },
        );
      }}
    >
      <div className="field wide">
        <label htmlFor="complete-notes">
          Private note (optional, never shown to the household)
        </label>
        <textarea
          id="complete-notes"
          value={notes}
          rows={3}
          maxLength={MAX_NOTE_LENGTH}
          onChange={(event) => {
            setNotes(event.target.value);
          }}
        />
      </div>
    </ActionPanel>
  );
}
