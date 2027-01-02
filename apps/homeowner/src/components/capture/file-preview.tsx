'use client';

import { useEffect, useRef, useState } from 'react';

import {
  MAX_CROP,
  NO_EDIT,
  type PhotoEdit,
  drawPhoto,
  editedPhoto,
  isEdited,
  outputType,
  turned,
} from '../../lib/capture/photo-edit';
import { attachClip, previewKind } from '../../lib/capture/preview';

/**
 * The small picture of a chosen file and the window it opens in (FIX-HO-005). Everything shown comes
 * from the memory of this page. While a file is still on the device it can be turned, cropped,
 * exchanged or removed; once Fixora has it, it is evidence and the window only shows it.
 */

/** Where the file is: only `received` means Fixora has it. */
export type FileStage = 'device' | 'sending' | 'failed' | 'unconfirmed' | 'received';

const THUMB_WIDTH = 240;

/**
 * Reads the photo once per file; `none` when this browser cannot show that kind. A small picture is
 * read small: a full photo held for every row would fill the memory of a phone.
 */
function usePhoto(blob: Blob, wanted: boolean, width?: number): ImageBitmap | 'none' | undefined {
  const [photo, setPhoto] = useState<
    { readonly of: Blob; readonly bitmap: ImageBitmap | 'none' } | undefined
  >(undefined);
  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    let made: ImageBitmap | undefined;
    const reading =
      width === undefined
        ? createImageBitmap(blob)
        : createImageBitmap(blob, { resizeWidth: width, resizeQuality: 'medium' });
    reading.then(
      (bitmap) => {
        if (gone) {
          bitmap.close();
          return;
        }
        made = bitmap;
        setPhoto({ of: blob, bitmap });
      },
      () => {
        if (!gone) setPhoto({ of: blob, bitmap: 'none' });
      },
    );
    return () => {
      gone = true;
      made?.close();
    };
  }, [blob, wanted, width]);
  return photo?.of === blob ? photo.bitmap : undefined;
}

function PhotoCanvas({
  photo,
  edit,
  label,
  maxSide,
}: {
  readonly photo: ImageBitmap;
  readonly edit: PhotoEdit;
  readonly label: string | undefined;
  readonly maxSide: number;
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    // a closed bitmap has no size; it is replaced by the next read
    if (canvas.current !== null && photo.width > 0) drawPhoto(canvas.current, photo, edit, maxSide);
  }, [photo, edit, maxSide]);
  return (
    <canvas
      ref={canvas}
      data-testid="photo"
      {...(label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    />
  );
}

function Clip({
  blob,
  label,
  kind,
  small,
}: {
  readonly blob: Blob;
  readonly label: string;
  readonly kind: 'video' | 'audio';
  readonly small: boolean;
}) {
  const element = useRef<HTMLVideoElement | null>(null);
  const [broken, setBroken] = useState<Blob | undefined>(undefined);
  const shown = broken !== blob;
  useEffect(() => {
    if (!shown || element.current === null) return;
    return attachClip(element.current, blob);
  }, [blob, shown]);
  if (!shown) return <NoPreview small={small} />;
  const onError = (): void => {
    setBroken(blob);
  };
  if (small) {
    return (
      <video ref={element} muted playsInline preload="auto" aria-hidden="true" onError={onError} />
    );
  }
  // the person's own recording: there are no captions to offer for it
  return kind === 'audio' ? (
    <audio ref={element} controls aria-label={label} onError={onError} />
  ) : (
    <video ref={element} controls playsInline aria-label={label} onError={onError} />
  );
}

function NoPreview({ small }: { readonly small: boolean }) {
  return small ? (
    <span className="icon-chip" data-icon="file" aria-hidden="true" />
  ) : (
    <p className="help" data-testid="no-preview">
      This browser cannot show this file. It can still be sent.
    </p>
  );
}

export function Thumbnail({
  blob,
  label,
  onOpen,
}: {
  readonly blob: Blob;
  readonly label: string;
  readonly onOpen: () => void;
}) {
  const kind = previewKind(blob.type);
  const photo = usePhoto(blob, kind === 'photo', THUMB_WIDTH);
  return (
    <button type="button" className="thumb" aria-label={`Open ${label}`} onClick={onOpen}>
      {kind === 'photo' ? (
        photo === undefined ? null : photo === 'none' ? (
          <NoPreview small />
        ) : (
          <PhotoCanvas photo={photo} edit={NO_EDIT} label={undefined} maxSide={THUMB_WIDTH} />
        )
      ) : kind === 'video' ? (
        <Clip blob={blob} label={label} kind="video" small />
      ) : (
        <NoPreview small />
      )}
    </button>
  );
}

const SIDES = [
  ['top', 'Cut from the top'],
  ['bottom', 'Cut from the bottom'],
  ['left', 'Cut from the left'],
  ['right', 'Cut from the right'],
] as const;

const STAGE_TEXT: Readonly<Record<Exclude<FileStage, 'device'>, string>> = {
  sending: 'This file is being sent, so it cannot be changed now.',
  failed: 'This file was not sent. Close this window to see why, or remove the file.',
  unconfirmed:
    'We could not confirm whether Fixora received this file. Close this window to try again, or remove the file.',
  received: 'Fixora already has this file, so it can no longer be changed or removed here.',
};

export function FileWindow({
  blob,
  label,
  stage,
  accept,
  onChange,
  onRemove,
  onClose,
}: {
  readonly blob: Blob;
  readonly label: string;
  readonly stage: FileStage;
  readonly accept: string;
  /** Takes the new file; answers why not when it is refused. */
  readonly onChange: (blob: Blob) => Promise<string | undefined>;
  readonly onRemove: () => void;
  readonly onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const kind = previewKind(blob.type);
  const photo = usePhoto(blob, kind === 'photo');
  const [edit, setEdit] = useState<PhotoEdit>(NO_EDIT);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  /** The person is closing with a change they have not saved. */
  const [leaving, setLeaving] = useState(false);
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const saveButton = useRef<HTMLButtonElement | null>(null);
  // still on this device: it may be changed or removed
  const editable = stage === 'device';
  useEffect(() => {
    const element = dialog.current;
    if (element !== null && !element.open) element.showModal();
  }, []);

  useEffect(() => {
    // the button that was pressed went away with the change it saved
    if (saved && !saving) closeButton.current?.focus();
  }, [saved, saving]);
  useEffect(() => {
    // the question stands below the photo: the answer to it comes into view with the focus
    if (leaving) saveButton.current?.focus();
  }, [leaving]);

  const take = async (next: Blob): Promise<void> => {
    setSaved(false);
    setSaving(true);
    const refused = await onChange(next);
    setSaving(false);
    // the window went away meanwhile
    if (dialog.current?.open !== true) return;
    setProblem(refused);
    setSaved(refused === undefined);
    if (refused !== undefined) return;
    setEdit(NO_EDIT);
    setLeaving(false);
  };
  const type = outputType(blob.type, accept.split(','));
  const canEdit =
    editable && kind === 'photo' && photo !== undefined && photo !== 'none' && type !== undefined;

  const save = async (): Promise<void> => {
    if (photo === undefined || photo === 'none' || type === undefined || saving) return;
    setSaving(true);
    const next = await editedPhoto(photo, edit, type);
    setSaving(false);
    // the window went away meanwhile: nothing is changed behind it
    if (dialog.current?.open !== true) return;
    if (next === undefined) setProblem('This photo could not be changed here.');
    else await take(next);
  };

  const unsaved = canEdit && isEdited(edit);
  const change = (next: PhotoEdit): void => {
    setSaved(false);
    setLeaving(false);
    setEdit(next);
  };
  /** Closes, unless a change would be lost without a word: a crop may hide something private. */
  const leave = (): void => {
    if (saving) return;
    if (unsaved) setLeaving(true);
    else dialog.current?.close();
  };

  return (
    <dialog
      ref={dialog}
      className="card file-window"
      aria-labelledby="file-window-heading"
      onClose={onClose}
      onCancel={(event) => {
        // the file input inside the window has a cancel of its own
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        leave();
      }}
      onKeyDown={(event) => {
        // a browser closes on a second Escape without asking
        if (event.key !== 'Escape') return;
        event.preventDefault();
        leave();
      }}
    >
      <h2 id="file-window-heading">{label}</h2>
      <div className="file-stage">
        {kind !== 'photo' ? (
          <Clip blob={blob} label={label} kind={kind} small={false} />
        ) : photo === undefined ? (
          <p role="status">Opening</p>
        ) : photo === 'none' ? (
          <NoPreview small={false} />
        ) : (
          <PhotoCanvas photo={photo} edit={edit} label={label} maxSide={1600} />
        )}
      </div>
      {problem === undefined ? null : (
        <p role="alert" data-testid="file-problem">
          {problem}
        </p>
      )}
      {canEdit ? (
        <>
          <p className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                change(turned(edit, -1));
              }}
            >
              Turn left
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                change(turned(edit, 1));
              }}
            >
              Turn right
            </button>
          </p>
          <details>
            <summary>Crop</summary>
            <div className="crop">
              {SIDES.map(([side, text]) => (
                <label key={side}>
                  {text}
                  <input
                    type="range"
                    min={0}
                    max={MAX_CROP}
                    value={edit[side]}
                    onChange={(event) => {
                      change({ ...edit, [side]: Number(event.target.value) });
                    }}
                  />
                </label>
              ))}
            </div>
          </details>
        </>
      ) : null}
      {editable ? (
        <p>
          <label htmlFor="replace-file">Use a different file instead</label>{' '}
          <input
            id="replace-file"
            type="file"
            disabled={saving}
            accept={accept}
            onChange={(event) => {
              const next = event.currentTarget.files?.[0];
              if (next !== undefined) void take(next);
              event.currentTarget.value = '';
            }}
          />
        </p>
      ) : (
        <p className="help" data-testid={stage === 'received' ? 'file-kept' : 'file-stage'}>
          {STAGE_TEXT[stage]}
        </p>
      )}
      <p role="status" data-testid="file-saved">
        {saving ? 'Getting the photo ready.' : saved ? 'Your change is saved.' : ''}
      </p>
      {leaving && unsaved ? (
        <p role="alert" data-testid="file-unsaved">
          Your change is not saved yet. Without saving, the photo is sent as it was.
        </p>
      ) : null}
      <p className="actions">
        {unsaved ? (
          <button type="button" ref={saveButton} disabled={saving} onClick={() => void save()}>
            {saving ? 'Saving' : 'Save changes'}
          </button>
        ) : null}
        {editable || stage === 'failed' || stage === 'unconfirmed' ? (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              dialog.current?.close();
              onRemove();
            }}
          >
            Remove this file
          </button>
        ) : null}
        <button
          type="button"
          className="secondary"
          ref={closeButton}
          disabled={saving}
          onClick={() => {
            if (leaving) dialog.current?.close();
            else leave();
          }}
        >
          {leaving && unsaved ? 'Close without saving' : 'Close'}
        </button>
      </p>
    </dialog>
  );
}
