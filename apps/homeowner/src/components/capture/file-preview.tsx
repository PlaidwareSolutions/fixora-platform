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

/** Reads the photo once per file; `none` when this browser cannot show that kind. */
function usePhoto(blob: Blob, wanted: boolean): ImageBitmap | 'none' | undefined {
  const [photo, setPhoto] = useState<
    { readonly of: Blob; readonly bitmap: ImageBitmap | 'none' } | undefined
  >(undefined);
  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    let made: ImageBitmap | undefined;
    createImageBitmap(blob).then(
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
  }, [blob, wanted]);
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
  const photo = usePhoto(blob, kind === 'photo');
  return (
    <button type="button" className="thumb" aria-label={`Open ${label}`} onClick={onOpen}>
      {kind === 'photo' ? (
        photo === undefined ? null : photo === 'none' ? (
          <NoPreview small />
        ) : (
          <PhotoCanvas photo={photo} edit={NO_EDIT} label={undefined} maxSide={240} />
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

export function FileWindow({
  blob,
  label,
  editable,
  accept,
  onChange,
  onRemove,
  onClose,
}: {
  readonly blob: Blob;
  readonly label: string;
  /** Still on this device: it may be changed or removed. */
  readonly editable: boolean;
  readonly accept: string;
  /** Takes the new file; answers why not when it is refused. */
  readonly onChange: (blob: Blob) => string | undefined;
  readonly onRemove: () => void;
  readonly onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const kind = previewKind(blob.type);
  const photo = usePhoto(blob, kind === 'photo');
  const [edit, setEdit] = useState<PhotoEdit>(NO_EDIT);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    if (element !== null && !element.open) element.showModal();
  }, []);

  const take = (next: Blob): void => {
    const refused = onChange(next);
    setProblem(refused);
    if (refused === undefined) setEdit(NO_EDIT);
  };
  const type = outputType(blob.type, accept.split(','));
  const canEdit =
    editable && kind === 'photo' && photo !== undefined && photo !== 'none' && type !== undefined;

  const save = async (): Promise<void> => {
    if (photo === undefined || photo === 'none' || type === undefined || saving) return;
    setSaving(true);
    const next = await editedPhoto(photo, edit, type);
    setSaving(false);
    if (next === undefined) setProblem('This photo could not be changed here.');
    else take(next);
  };

  return (
    <dialog
      ref={dialog}
      className="card file-window"
      aria-labelledby="file-window-heading"
      onClose={onClose}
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
                setEdit(turned(edit, -1));
              }}
            >
              Turn left
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setEdit(turned(edit, 1));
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
                      setEdit({ ...edit, [side]: Number(event.target.value) });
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
            accept={accept}
            onChange={(event) => {
              const next = event.currentTarget.files?.[0];
              if (next !== undefined) take(next);
              event.currentTarget.value = '';
            }}
          />
        </p>
      ) : (
        <p className="help" data-testid="file-kept">
          Fixora already has this file, so it can no longer be changed or removed here.
        </p>
      )}
      <p className="actions">
        {canEdit && isEdited(edit) ? (
          <button type="button" disabled={saving} onClick={() => void save()}>
            {saving ? 'Saving' : 'Save changes'}
          </button>
        ) : null}
        {editable ? (
          <button type="button" className="secondary" onClick={onRemove}>
            Remove this file
          </button>
        ) : null}
        <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </p>
    </dialog>
  );
}
