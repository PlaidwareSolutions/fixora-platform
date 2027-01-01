import { renderToStaticMarkup } from 'react-dom/server';
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';

import {
  CaptureView,
  ConsentView,
  DeclinedView,
  PeopleView,
  SentResult,
  UnavailableView,
} from './capture-views';

const REQUIREMENTS = {
  wording_set_id: 'w',
  version: 0,
  release_status: 'NOT_FOR_RELEASE' as const,
  media_limits: null,
  consents: [
    { consent_type: 'media_capture' as const, purpose_text: 'SERVER MEDIA TEXT' },
    { consent_type: 'audio_narration' as const, purpose_text: 'SERVER AUDIO TEXT' },
  ],
  people_in_frame: { confirmation_key: 'k', text: 'SERVER PEOPLE TEXT' },
  declined_notice: 'SERVER DECLINED TEXT',
  no_evidence_notice: 'SERVER NO EVIDENCE TEXT',
  guidance: [{ key: 'framing', text: 'SERVER GUIDE ONE' }],
};
const noop = () => undefined;
const html = (node: React.ReactElement): string => renderToStaticMarkup(node);

describe('the capture views show the server wording and nothing assumed', () => {
  it('the consent view carries each purpose text and no checkbox is pre-checked', () => {
    const markup = html(
      <ConsentView requirements={REQUIREMENTS} busy={false} onGrant={noop} onDecline={noop} />,
    );
    expect(markup).toContain('SERVER MEDIA TEXT');
    expect(markup).toContain('SERVER AUDIO TEXT');
    expect(markup).not.toContain('checked');
  });

  it('the declined and people views show the server text', () => {
    expect(html(<DeclinedView notice="SERVER DECLINED TEXT" onChange={noop} />)).toContain(
      'SERVER DECLINED TEXT',
    );
    expect(html(<PeopleView text="SERVER PEOPLE TEXT" busy={false} onConfirm={noop} />)).toContain(
      'SERVER PEOPLE TEXT',
    );
  });

  it('with no limits the screen offers nothing', () => {
    const markup = html(<UnavailableView />);
    expect(markup).toContain('not available yet');
    expect(markup).not.toContain('<input');
  });

  const view = (over: Partial<Parameters<typeof CaptureView>[0]> = {}) =>
    html(
      <CaptureView
        requirements={REQUIREMENTS}
        items={[]}
        unfinished={[]}
        notes={[]}
        device="idle"
        videoRef={createRef()}
        videoOffered
        narrationOffered={false}
        narrating={false}
        online
        canSend
        sending={false}
        accept="video/webm"
        onStartCamera={noop}
        onRecord={noop}
        onStopRecording={noop}
        onCloseCamera={noop}
        onNarrate={noop}
        onStopNarration={noop}
        onFiles={noop}
        onOpen={noop}
        onUploadNow={noop}
        onRetry={noop}
        onRemove={noop}
        onRemoveUnfinished={noop}
        onSend={noop}
        onWithdraw={noop}
        {...over}
      />,
    );

  it('shows the guidance, offers narration only when told to, and states that sending is last', () => {
    expect(view()).toContain('SERVER GUIDE ONE');
    expect(view()).not.toContain('Record spoken narration');
    expect(view({ narrationOffered: true })).toContain('Record spoken narration');
    expect(view()).toContain('Sending is the last step');
  });

  it('a stored file reads "Received" and a failed one reads "Not sent", never the other way', () => {
    const base = {
      id: 'a',
      label: 'File 1',
      sizeText: '1 KB',
      progress: undefined,
      reason: undefined,
      retryable: false,
    };
    expect(view({ items: [{ ...base, state: 'UPLOADED' }] })).toContain('Received');
    const failed = view({ items: [{ ...base, state: 'FAILED', reason: 'mismatch' }] });
    expect(failed).toContain('Not sent');
    expect(failed).not.toContain('Received');
    expect(failed).toContain('Ask for help');
  });

  it('a file without a clear answer reads "Not confirmed", never "Not sent", and can be tried again', () => {
    const markup = view({
      items: [
        {
          id: 'a',
          label: 'File 1',
          sizeText: '1 KB',
          progress: undefined,
          state: 'FAILED',
          reason: 'unconfirmed',
          retryable: true,
        },
      ],
    });
    expect(markup).toContain('Not confirmed');
    expect(markup).toContain('it is not added twice');
    expect(markup).toContain('Try again');
    expect(markup).not.toContain('Not sent');
    expect(markup).not.toContain('Received');
  });

  it('a file still on the device can be opened, edited and removed; a received one can only be opened', () => {
    const base = {
      id: 'a',
      blob: new Blob(['x'], { type: 'image/png' }),
      label: 'Photo 1',
      sizeText: '1 KB',
      progress: undefined,
      reason: undefined,
      retryable: false,
    };
    const ready = view({ items: [{ ...base, state: 'SELECTED_OR_CAPTURED' }] });
    for (const text of ['Open Photo 1', 'Edit Photo 1', 'Remove Photo 1', 'Upload now']) {
      expect(ready).toContain(text);
    }
    expect(ready).toContain('only on this page, and are lost');
    const kept = view({ items: [{ ...base, state: 'UPLOADED' }] });
    expect(kept).toContain('Open Photo 1');
    for (const text of ['Edit Photo 1', 'Remove Photo 1', 'Upload now']) {
      expect(kept).not.toContain(text);
    }
  });

  it('offline: a retryable failure offers Resume; the send button is off when told', () => {
    const base = {
      id: 'a',
      label: 'File 1',
      sizeText: '1 KB',
      progress: undefined,
      state: 'FAILED' as const,
    };
    expect(
      view({ online: false, items: [{ ...base, reason: 'offline', retryable: true }] }),
    ).toContain('Resume');
    expect(view({ canSend: false })).toMatch(/disabled=""[^>]*>Send my case/);
  });

  it('with no verified file the server sentence and an explicit confirmation are shown before Send', () => {
    const markup = view({ noEvidenceText: 'SERVER NO EVIDENCE TEXT', noEvidenceConfirmed: false });
    expect(markup).toContain('SERVER NO EVIDENCE TEXT');
    expect(markup).toContain('I confirm');
    expect(markup).not.toContain('checked');
    expect(view()).not.toContain('no-evidence-text');
  });

  it('a closed case reads as one that can no longer take files, and a file being sent can be removed (N-2, m-6)', () => {
    const base = { id: 'a', label: 'File 1', sizeText: '1 KB', progress: 10, retryable: false };
    const closed = view({
      items: [{ ...base, state: 'FAILED', reason: 'not_editable' }],
    });
    expect(closed).toContain('Files can no longer be added here.');
    expect(closed).not.toContain('changed in the meantime');
    const sending = view({ items: [{ ...base, state: 'UPLOADING', reason: undefined }] });
    expect(sending).toContain('Remove');
  });

  it('a denied camera explains and keeps the file chooser', () => {
    const markup = view({ device: 'denied' });
    expect(markup).toContain('camera-denied');
    expect(markup).toContain('type="file"');
  });

  it('the sent result shows the server notice for the outcome and does not call a review a stop', () => {
    const markup = html(
      <SentResult kind="held" outcome="review" notice="SERVER REVIEW TEXT" statusHref="/s" />,
    );
    expect(markup).toContain('SERVER REVIEW TEXT');
    expect(markup).not.toContain('role="alert"');
    expect(
      html(<SentResult kind="stop" outcome="deny" notice="STOP TEXT" statusHref="/s" />),
    ).toContain('role="alert"');
  });
});
