import type { ReactNode, RefCallback } from 'react';

import type { LabelPicture } from '../../lib/label-photo/picture';
import {
  type LabelField,
  type LabelProblem,
  type LabelTexts,
  type Suggestion,
  type Suggestions,
  LABEL_FIELDS,
} from '../../lib/label-photo/read';

/** The states of the label photo panel (FIX-TECH-023). The typed fields are under every one of them. */
export type LabelPhase =
  | { readonly kind: 'ready' }
  | { readonly kind: 'reading'; readonly picture?: LabelPicture }
  | { readonly kind: 'read'; readonly picture: LabelPicture; readonly found: Suggestions }
  | {
      readonly kind: 'problem';
      readonly problem: LabelProblem;
      readonly retryAfterMs?: number | undefined;
      /** Kept when the same picture may be sent again. */
      readonly picture?: LabelPicture | undefined;
    }
  | { readonly kind: 'not_available' };

const NAMES: Readonly<Record<LabelField, string>> = Object.freeze({
  manufacturer: 'Maker',
  modelNumber: 'Model number',
  serialNumber: 'Serial number',
});

interface ProblemWords {
  readonly title: string;
  readonly body: string;
  /** The same picture may be sent again. */
  readonly again?: true;
  /** Another photo would end the same way for now. */
  readonly noPhoto?: true;
}
const PROBLEMS: Readonly<Record<LabelProblem, ProblemWords>> = Object.freeze({
  unreadable: {
    title: 'This label could not be read',
    body: 'Move closer, hold the phone still and avoid glare. A worn label is often faster to type.',
  },
  nothing_found: {
    title: 'No maker, model or serial number on this photo',
    body: 'Photograph the label that shows the model and serial number, or type them.',
  },
  refused_picture: {
    title: 'This picture cannot be used',
    body: 'Take a new photo, or choose a JPEG or PNG picture.',
  },
  not_allowed: {
    title: 'The homeowner has not allowed photos',
    body: 'Type the numbers.',
    noPhoto: true,
  },
  offline: {
    title: 'No connection',
    body: 'Reading a label needs a connection. The photo is not kept to be read later. Try again once you are connected, or type the numbers.',
    again: true,
  },
  too_many: {
    title: 'Too many photos for now',
    body: 'Wait before you try another one, or type the numbers.',
    noPhoto: true,
  },
  day_full: {
    title: 'No more photos today',
    body: 'Type the numbers. You can try a photo again in a day.',
    noPhoto: true,
  },
  failed: {
    title: 'The photo could not be read this time',
    body: 'Try again, or type the numbers.',
    again: true,
  },
});

/** Who reads the photo and how long it may be kept: FD-14 statement 7 as amended. Draft for counsel. */
const PHOTO_NOTE =
  'An AI service reads the text on your photo. Fixora does not store the photo and does not add it to the evidence of this job. The AI company may keep it for up to 30 days, and longer if its safety systems flag it.';

function waitText(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  return minutes === 1 ? '1 minute' : `${String(minutes)} minutes`;
}

function Picture({ picture }: { readonly picture: LabelPicture }) {
  // eslint-disable-next-line @next/next/no-img-element -- a picture held in memory; nothing to optimise
  return <img className="label-picture" src={picture.url} alt="The photo of the label" />;
}

/** Where the form stands beside what the photo showed; it follows the form as it is corrected. */
function formWords(found: Suggestion | null, text: string): string | undefined {
  const empty = text.trim() === '';
  if (found === null) return empty ? undefined : `The form has “${text}”.`;
  if (empty) return 'Not in the form.';
  return text === found.value ? 'In the form below.' : `The form keeps “${text}”.`;
}

function Found({
  name,
  found,
  text,
}: {
  readonly name: string;
  readonly found: Suggestion | null;
  readonly text: string;
}) {
  const words = formWords(found, text);
  return (
    <div>
      <dt>{name}</dt>
      <dd>
        {found === null ? 'Not found on this photo.' : <code>{found.value}</code>}
        {found?.unsure === true ? (
          <strong className="label-help">Not every character was clear. Look twice.</strong>
        ) : null}
        {words === undefined ? null : <span className="label-help">{words}</span>}
      </dd>
    </div>
  );
}

export interface LabelPhotoActions {
  readonly onTake: () => void;
  readonly onChoose: () => void;
  readonly onCancel: () => void;
  readonly onFillEmpty: () => void;
  readonly onAgain: () => void;
  readonly onType: () => void;
}

export function LabelPhotoView({
  phase,
  current,
  online,
  headingRef,
  actions,
}: {
  readonly phase: LabelPhase;
  /** What the form's fields hold now. */
  readonly current: LabelTexts;
  readonly online: boolean;
  /** What the focus goes to in this state. */
  readonly headingRef?: RefCallback<HTMLElement>;
  readonly actions: LabelPhotoActions;
}) {
  // the key makes other words another element: the focus then really moves, and a screen reader reads it
  const heading = (text: string) => (
    <h4 key={text} ref={headingRef} tabIndex={-1}>
      {text}
    </h4>
  );
  // type="button": the panel stands inside the part form, and only "Record the part" may submit it
  const button = (text: string, onClick: () => void, main = false, off = false): ReactNode => (
    <button
      type="button"
      className={main ? undefined : 'secondary'}
      onClick={onClick}
      disabled={off}
    >
      {text}
    </button>
  );
  const type = button('Type the numbers instead', actions.onType);
  const another = button('Take another photo', actions.onTake, false, !online);
  const needsConnection = online ? null : (
    <p className="notice">
      Reading a label needs a connection, and this device is offline. Type the numbers.
    </p>
  );

  if (phase.kind === 'not_available') {
    return (
      <p
        ref={headingRef}
        tabIndex={-1}
        className="notice"
        data-testid="label-photo"
        data-phase={phase.kind}
      >
        Labels cannot be read from a photo on this job right now. Type the numbers.
      </p>
    );
  }
  let content: ReactNode;
  switch (phase.kind) {
    case 'ready':
      content = (
        <>
          {heading('Read the label')}
          <p>
            Photograph the label and Fixora fills in the maker, model and serial number for you to
            check. Only the label should be on the photo.
          </p>
          <p>{PHOTO_NOTE} (Placeholder)</p>
          {needsConnection}
          <p className="label-actions">
            {button('Photograph the label', actions.onTake, true, !online)}
            {button('Choose a photo', actions.onChoose, false, !online)}
          </p>
        </>
      );
      break;
    case 'reading':
      content = (
        <>
          {heading('Reading the label')}
          <div className="label-read">
            {phase.picture === undefined ? null : <Picture picture={phase.picture} />}
            <div>
              <p>This takes a few seconds. You can go on with the form.</p>
              <p className="label-actions">{button('Cancel', actions.onCancel)}</p>
            </div>
          </div>
        </>
      );
      break;
    case 'read': {
      const { found } = phase;
      const room = LABEL_FIELDS.some(
        (field) => found[field] !== null && current[field].trim() === '',
      );
      content = (
        <>
          {heading('Check these against the photo')}
          <div className="label-read">
            <Picture picture={phase.picture} />
            <div>
              <dl>
                {LABEL_FIELDS.map((field) => (
                  <Found
                    key={field}
                    name={NAMES[field]}
                    found={found[field]}
                    text={current[field]}
                  />
                ))}
              </dl>
              <p>Compare every character and correct it below. Nothing is recorded yet.</p>
              {needsConnection}
              <p className="label-actions">
                {room ? button('Fill the empty fields', actions.onFillEmpty, true) : null}
                {another}
              </p>
            </div>
          </div>
        </>
      );
      break;
    }
    case 'problem': {
      const { title, body, again, noPhoto } = PROBLEMS[phase.problem];
      content = (
        <>
          {heading(title)}
          <p>{body}</p>
          {phase.retryAfterMs === undefined ? null : (
            <p>You can try again in about {waitText(phase.retryAfterMs)}.</p>
          )}
          <p className="label-actions">
            {again === true && phase.picture !== undefined
              ? button('Try again', actions.onAgain, true, !online)
              : null}
            {noPhoto === true ? null : another}
            {type}
          </p>
        </>
      );
    }
  }
  return (
    <section
      className="label-photo"
      aria-label="Photo of the label"
      data-testid="label-photo"
      data-phase={phase.kind}
    >
      {content}
    </section>
  );
}
