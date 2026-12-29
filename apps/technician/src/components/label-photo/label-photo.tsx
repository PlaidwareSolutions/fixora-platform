'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { isOnline, watchConnection } from '../../lib/connectivity';
import { type LabelPicture, labelPicture } from '../../lib/label-photo/picture';
import {
  type LabelField,
  type LabelTexts,
  type ReadLabel,
  LABEL_FIELDS,
  fillFrom,
} from '../../lib/label-photo/read';
import { type LabelPhase, LabelPhotoView } from './label-photo-view';

/** The ids of the form's fields, to find the one the person is in and to lead them to typing. */
const FIELD_IDS: Readonly<Record<LabelField, string>> = Object.freeze({
  manufacturer: 'part-manufacturer',
  modelNumber: 'part-model',
  serialNumber: 'part-serial',
});

/**
 * Fills Maker, Model number and Serial number of the part form from a photo of the label
 * (FIX-TECH-023). It records nothing: the form's own button does. Text the technician typed or
 * corrected is never replaced. The photo is held here only, while the form is open; when the form goes
 * (a record, a new read of the parts, another person), a read still running ends and its answer is not
 * used. Renders nothing where `read` is not given (D-1).
 */
export function LabelPhoto({
  read,
  current,
  onFill,
}: {
  readonly read: ReadLabel | undefined;
  readonly current: LabelTexts;
  readonly onFill: (values: Partial<Record<LabelField, string>>) => void;
}) {
  const [phase, setPhase] = useState<LabelPhase>({ kind: 'ready' });
  const online = useSyncExternalStore(watchConnection, isOnline, () => true);
  const running = useRef<AbortController | undefined>(undefined);
  /** What a photo put in the form: a later photo may replace it, unlike typed text. */
  const byPhoto = useRef<Partial<Record<LabelField, string>>>({});
  /** The form as it is when an answer arrives, not as it was at the press. */
  const form = useRef({ current, onFill });
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLParagraphElement>(null);
  const moved = useRef(false);

  useEffect(() => {
    form.current = { current, onFill };
  });
  useEffect(() => () => running.current?.abort(), []);
  // the pressed button is gone with its state: the focus goes to what replaced it. A person who has
  // gone on to a field keeps it, and the change is announced instead
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const at = document.activeElement;
    const free = at === null || at === document.body || panel.current?.contains(at) === true;
    if (free) heading.current?.focus();
    const told = free && heading.current !== null;
    const news = heading.current ?? panel.current;
    if (live.current !== null)
      live.current.textContent = told ? '' : `Photo of the label: ${news?.textContent ?? ''}`;
  }, [phase]);

  if (read === undefined) return null;

  const show = (next: LabelPhase): void => {
    moved.current = true;
    setPhase(next);
  };
  const fill = (found: Extract<LabelPhase, { kind: 'read' }>['found']): void => {
    const at = document.activeElement?.id;
    const busyField = LABEL_FIELDS.find((field) => FIELD_IDS[field] === at);
    const values = fillFrom(found, form.current.current, byPhoto.current, busyField);
    if (Object.keys(values).length === 0) return;
    byPhoto.current = { ...byPhoto.current, ...values };
    form.current.onFill(values);
  };
  /** A new read ends the one before it. */
  const begin = (): AbortController => {
    running.current?.abort();
    running.current = new AbortController();
    return running.current;
  };

  const send = async (picture: LabelPicture, controller: AbortController): Promise<void> => {
    if (!isOnline()) {
      show({ kind: 'problem', problem: 'offline', picture });
      return;
    }
    show({ kind: 'reading', picture });
    const outcome = await read(picture.base64, controller.signal);
    if (controller.signal.aborted) return;
    switch (outcome.kind) {
      case 'read':
        fill(outcome.found);
        show({ kind: 'read', picture, found: outcome.found });
        return;
      case 'problem':
        show({ ...outcome, picture });
        return;
      case 'not_available':
        show({ kind: 'not_available' });
        return;
      case 'cancelled':
        show({ kind: 'ready' });
    }
  };

  const picked = async (input: HTMLInputElement): Promise<void> => {
    const file = input.files?.[0];
    if (file === undefined) return;
    const controller = begin();
    show({ kind: 'reading' });
    const picture = await labelPicture(file);
    input.value = ''; // the same file may be chosen again, and the page holds no original
    if (controller.signal.aborted) return;
    if (picture === undefined) show({ kind: 'problem', problem: 'refused_picture' });
    else await send(picture, controller);
  };

  const field = (ref: typeof camera, testId: string, capture: boolean) => (
    <input
      ref={ref}
      type="file"
      accept="image/*"
      hidden
      data-testid={testId}
      {...(capture ? { capture: 'environment' as const } : {})}
      onChange={(event) => void picked(event.currentTarget)}
    />
  );
  return (
    <>
      <div ref={panel}>
        {field(camera, 'label-camera', true)}
        {field(library, 'label-library', false)}
        <LabelPhotoView
          phase={phase}
          current={current}
          online={online}
          headingRef={heading}
          actions={{
            onTake: () => camera.current?.click(),
            onChoose: () => library.current?.click(),
            onCancel: () => {
              running.current?.abort();
              show({ kind: 'ready' });
            },
            onFillEmpty: () => {
              if (phase.kind !== 'read') return;
              fill(phase.found);
              heading.current?.focus(); // the pressed button goes away
            },
            onAgain: () => {
              if (phase.kind === 'problem' && phase.picture !== undefined)
                void send(phase.picture, begin());
            },
            onType: () => {
              setPhase({ kind: 'ready' });
              const next =
                LABEL_FIELDS.find((name) => current[name].trim() === '') ?? 'manufacturer';
              document.getElementById(FIELD_IDS[next])?.focus();
            },
          }}
        />
      </div>
      <p ref={live} role="status" className="label-news" data-testid="label-news" />
    </>
  );
}
