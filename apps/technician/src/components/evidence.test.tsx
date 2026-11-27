import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Attempt, EvidenceView } from '../lib/evidence';
import {
  EvidenceBody,
  type EvidenceBodyProps,
  PROBLEM_BODIES,
  PROBLEM_TITLES,
  type Screen,
  announcementOf,
  limitsWords,
  retryOffered,
} from './evidence';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const E1 = '11111111-1111-4111-8111-111111111111';
const E2 = '22222222-2222-4222-8222-222222222222';
const E3 = '33333333-2222-4222-8222-222222222222';
const handlers = {
  choose: () => undefined,
  pick: () => undefined,
  send: () => undefined,
  retry: () => undefined,
  check: () => undefined,
  remove: () => undefined,
  reload: () => undefined,
};
const view = (over: Partial<EvidenceView> = {}): EvidenceView => ({
  workOrderId: WORK_ORDER,
  items: [
    {
      id: E1,
      kind: 'BEFORE',
      contentType: 'image/jpeg',
      sizeBytes: 2_621_440,
      status: 'attached',
      attachedAt: '2030-01-05T15:00:00Z',
    },
    {
      id: E2,
      kind: 'AFTER',
      contentType: 'image/png',
      sizeBytes: 2048,
      status: 'not_attached',
      attachedAt: null,
    },
    {
      id: E3,
      kind: 'COMPLETION',
      contentType: 'image/heic',
      sizeBytes: 4096,
      status: 'open',
      attachedAt: null,
    },
  ],
  canAdd: true,
  limits: {
    allowedContentTypes: ['image/jpeg', 'image/png', 'image/heic'],
    maxSizeBytes: 20_971_520,
  },
  ...over,
});
const ready = (over: Partial<EvidenceView> = {}): Screen => ({ phase: 'ready', view: view(over) });
const attempt = (over: Partial<Attempt> = {}): Attempt => ({
  file: new Blob(['x']),
  kind: 'AFTER',
  contentType: 'image/jpeg',
  sizeBytes: 2048,
  evidenceId: E3,
  stored: false,
  linkFailures: 0,
  ...over,
});
function render(over: Partial<EvidenceBodyProps> = {}): string {
  return renderToStaticMarkup(
    <EvidenceBody
      screen={ready()}
      requestId={REQUEST}
      uploadOffered
      attempt={undefined}
      phase="idle"
      progress={null}
      picked={undefined}
      kind={null}
      kindProblem={false}
      notice={undefined}
      canRetry={false}
      handlers={handlers}
      {...over}
    />,
  );
}
const count = (html: string, id: string) => html.split(`data-testid="${id}"`).length - 1;

describe('FIX-TECH-010 evidence screen', () => {
  it('can_add_evidence true with limits and a storage origin: the kind choice and both capture controls, accepting exactly the server list', () => {
    const html = render();
    expect(count(html, 'evidence-form')).toBe(1);
    for (const kind of ['BEFORE', 'AFTER', 'SCOPE_CHANGE', 'COMPLETION']) {
      expect(html).toContain(`data-testid="evidence-kind-${kind}"`);
      expect(html).toContain(`for="evidence-kind-${kind}"`);
    }
    expect(html).toContain('<legend>What the photo shows</legend>');
    expect(html).toMatch(
      /id="evidence-camera"[^>]*accept="image\/jpeg,image\/png,image\/heic"[^>]*capture="environment"/,
    );
    expect(html).toMatch(/id="evidence-file"[^>]*accept="image\/jpeg,image\/png,image\/heic"/);
    expect(html).not.toMatch(/id="evidence-file"[^>]*capture/);
    expect(html).not.toContain('multiple');
    expect(html).toContain('for="evidence-camera"');
    expect(html).toContain('for="evidence-file"');
    // the limits are the server's, in words
    expect(html).toContain('Fixora takes JPEG, PNG, HEIC photos of up to 20 MB each.');
    // no send until a photo is on the page
    expect(count(html, 'evidence-send')).toBe(0);
  });

  it('the limits sentence comes from the server statement only', () => {
    expect(limitsWords({ allowedContentTypes: ['image/png'], maxSizeBytes: 100_000 })).toBe(
      'Fixora takes PNG photos of up to 97.7 KB each.',
    );
  });

  it('a chosen photo is shown as not evidence yet, with Send and Remove', () => {
    const html = render({
      picked: { file: new Blob(['x']), contentType: 'image/jpeg', sizeBytes: 2_621_440 },
    });
    expect(count(html, 'evidence-picked')).toBe(1);
    expect(html).toContain('It is on this page only and is not evidence until Fixora attaches it.');
    expect(html).toContain('JPEG</span>, 2.5 MB');
    expect(count(html, 'evidence-send')).toBe(1);
    expect(count(html, 'evidence-picked-remove')).toBe(1);
  });

  it('a missing kind is marked on the choice itself and described', () => {
    const html = render({
      picked: { file: new Blob(['x']), contentType: 'image/jpeg', sizeBytes: 2048 },
      kindProblem: true,
    });
    expect(count(html, 'evidence-kind-problem')).toBe(1);
    expect(html.match(/type="radio"[^>]*aria-invalid="true"/g)).toHaveLength(4);
    expect(html).toContain('aria-describedby="evidence-kind-problem"');
  });

  it('can_add_evidence false: no capture control, a sentence that points to the scope screen; the list stays', () => {
    const html = render({ screen: ready({ canAdd: false }) });
    expect(count(html, 'evidence-closed')).toBe(1);
    expect(html).not.toContain('type="file"');
    expect(count(html, 'evidence-item')).toBe(3);
    // no state rule is restated in copy
    expect(html).not.toMatch(/in progress|arrived/i);
    // nothing to check when the server offers nothing
    expect(count(html, 'evidence-check')).toBe(0);
  });

  it('no limits set, or no storage origin in this app: "not available yet" and no capture control', () => {
    for (const html of [
      render({ screen: ready({ limits: null }) }),
      render({ uploadOffered: false }),
    ]) {
      expect(count(html, 'evidence-not-set-up')).toBe(1);
      expect(html).toContain('Photo upload is not available yet.');
      expect(html).not.toContain('type="file"');
    }
  });

  it('AC-1: "attached" is said only for rows the server holds as attached; an open slot is not evidence', () => {
    const html = render();
    expect(count(html, 'evidence-item-attached')).toBe(1);
    expect(html).toContain('Attached. Fixora confirmed it');
    expect(html).toContain('dateTime="2030-01-05T15:00:00Z"');
    expect(count(html, 'evidence-item-open')).toBe(1);
    expect(html).toContain('Started, not confirmed by Fixora. It is not evidence yet.');
    expect(count(html, 'evidence-item-not-attached')).toBe(1);
    // Check with Fixora only on the open slot
    expect(count(html, 'evidence-check')).toBe(1);
    // while the page's own photo is being attached, nothing claims it is attached
    const attaching = render({
      screen: ready({ items: [] }),
      attempt: attempt(),
      phase: 'attaching',
    });
    expect(attaching).not.toMatch(/Attached\. Fixora confirmed/);
    expect(attaching).toContain('It is not attached yet.');
    expect(count(attaching, 'evidence-empty')).toBe(1);
  });

  it('the confirmation notice appears only as the result of the server attach (a notice, not a list row)', () => {
    const html = render({ notice: { kind: 'attached' } });
    expect(count(html, 'evidence-result')).toBe(1);
    expect(html).toContain('Photo attached. Fixora confirmed it.');
  });

  it('while a step runs: no control, no Try again, no link, no read again; progress is text and a labelled bar', () => {
    const html = render({ attempt: attempt(), phase: 'uploading', progress: 40, canRetry: true });
    expect(html).not.toContain('type="file"');
    expect(count(html, 'evidence-retry')).toBe(0);
    expect(count(html, 'evidence-links')).toBe(0);
    expect(count(html, 'evidence-refresh')).toBe(0);
    expect(count(html, 'evidence-check')).toBe(0);
    expect(html).toMatch(/<label for="evidence-progress">Sent so far<\/label>/);
    expect(html).toContain('value="40"');
    expect(html).toContain('Sending the photo. It is not attached yet.');
  });

  it('AC-2: a failed upload shows recovery and keeps what the photo shows, its type and size', () => {
    const failed = attempt({
      kind: 'COMPLETION',
      sizeBytes: 2_621_440,
      failed: { problem: 'upload_failed', fields: [] },
    });
    const html = render({ attempt: failed, canRetry: retryOffered(failed) });
    expect(html).toContain(PROBLEM_TITLES.upload_failed);
    expect(html).toContain(PROBLEM_BODIES.upload_failed);
    expect(html).toContain('Completion: <span class="evidence-text">JPEG</span>, 2.5 MB');
    expect(count(html, 'evidence-retry')).toBe(1);
    expect(count(html, 'evidence-remove')).toBe(1);
    expect(html).toContain('Removing it here deletes nothing at Fixora.');
    // no capture control while the photo waits to be finished (one photo at a time)
    expect(html).not.toContain('type="file"');
  });

  it('a final answer offers no Try again; a refused file names the server limits', () => {
    for (const problem of [
      'not_now',
      'forbidden',
      'not_set_up',
      'file_refused',
      'not_accepted',
      'refused',
    ] as const) {
      const failed = attempt({ failed: { problem, fields: [] } });
      expect(retryOffered(failed), problem).toBe(false);
      const html = render({ attempt: failed, canRetry: retryOffered(failed) });
      expect(count(html, 'evidence-retry'), problem).toBe(0);
      expect(count(html, 'evidence-remove'), problem).toBe(1);
    }
    const refused = render({
      attempt: attempt({ failed: { problem: 'file_refused', fields: [] } }),
    });
    expect(refused).toContain('Fixora takes JPEG, PNG, HEIC photos of up to 20 MB each.');
    const invalid = render({
      attempt: attempt({ failed: { problem: 'not_accepted', fields: ['content_type'] } }),
    });
    expect(invalid).toContain('Fixora named what it did not accept: the type of file.');
  });

  it('an unknown outcome says "may or may not", with the support reference when unknown to this table', () => {
    const html = render({
      attempt: attempt({ failed: { problem: 'failed', fields: [], reference: 'ref-9' } }),
      canRetry: true,
    });
    expect(html).toContain('It may or may not have been attached.');
    expect(html).toContain('ref-9');
  });

  it('a slot from the server with no photo on the page: the photo must be taken again when it never arrived', () => {
    const html = render({
      attempt: attempt({ file: null, failed: { problem: 'not_stored', fields: [] } }),
    });
    expect(html).toContain('The photo is not on this page, so take or choose it again.');
    expect(
      retryOffered(attempt({ file: null, failed: { problem: 'not_stored', fields: [] } })),
    ).toBe(false);
  });

  it('the camera gave no photo: an explanation and the file choice, nothing else changed', () => {
    const html = render({ notice: { kind: 'no_photo' } });
    expect(html).toContain('No photo was taken');
    expect(html).toContain(
      'allow it in the device settings, or choose a photo from this device instead',
    );
    expect(count(html, 'evidence-file')).toBe(1);
    expect(count(html, 'evidence-item')).toBe(3);
  });

  it('the neutral refusal, the absent job and an unreadable answer show nothing of the evidence', () => {
    for (const phase of ['refused', 'absent', 'unreadable'] as const) {
      const html = render({ screen: { phase } });
      expect(count(html, `evidence-${phase}`)).toBe(1);
      expect(count(html, 'evidence-item')).toBe(0);
      expect(html).not.toContain('type="file"');
      expect(count(html, 'evidence-refresh')).toBe(1);
      expect(count(html, 'evidence-links')).toBe(1);
    }
  });

  it('a failed background re-read keeps the last view with a notice', () => {
    const html = render({ rereadFailed: true });
    expect(count(html, 'evidence-reread-failed')).toBe(1);
    expect(count(html, 'evidence-item')).toBe(3);
  });

  it('accessibility: one polite live region, headings per region, links in a labelled nav', () => {
    const html = render();
    expect(html.match(/aria-live="polite"/g)).toHaveLength(1);
    expect(html).not.toContain('role="status"');
    expect(html).toContain('<nav aria-label="This job"');
    expect(html).toMatch(/<h2 id="evidence-heading">Photos on this job<\/h2>/);
    expect(html).toContain(`href="/jobs/${REQUEST}/scope"`);
    expect(html).toContain(`href="/jobs/${REQUEST}/parts"`);
    expect(announcementOf('requesting', undefined, undefined)).toContain('not attached yet');
    expect(
      announcementOf('idle', attempt({ failed: { problem: 'unknown', fields: [] } }), undefined),
    ).toBe(PROBLEM_TITLES.unknown);
    expect(announcementOf('idle', undefined, { kind: 'attached' })).toBe(
      'Photo attached. Fixora confirmed it.',
    );
    expect(announcementOf('idle', undefined, undefined)).toBe('');
  });
});
