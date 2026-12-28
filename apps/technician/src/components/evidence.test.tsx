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
  noticeWords,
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
  workOrderId: WORK_ORDER,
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

describe('several photos in a row', () => {
  const chosen = (key: number) => ({
    file: new Blob(['x']),
    contentType: 'image/jpeg',
    sizeBytes: 2048,
    key,
  });
  it('one chosen photo keeps its words; more are counted, each with its own way off the page', () => {
    const one = render({ picked: chosen(1) });
    expect(one).toContain('The photo on this page');
    expect(one).toContain('Send the photo to Fixora');
    expect(one).toContain('Remove this photo from this page');
    const three = render({ picked: chosen(1), more: [chosen(2), chosen(3)] });
    expect(three).toContain('The 3 photos on this page');
    expect(three).toContain('Send 3 photos to Fixora');
    expect(count(three, 'evidence-picked-photo')).toBe(3);
    expect(three).toContain('Remove photo 3');
    expect(three).toContain('They are on this page only and are not evidence');
  });
  it('while one is sent the page says which; a failure says how many wait, unsent', () => {
    const going = render({
      attempt: attempt(),
      phase: 'uploading',
      place: { at: 2, of: 3 },
      picked: chosen(3),
    });
    expect(going).toContain('Photo 2 of 3');
    expect(going).not.toContain('evidence-waiting');
    const failed = render({
      attempt: attempt({ failed: { problem: 'upload_failed', fields: [] } }),
      picked: chosen(2),
      more: [chosen(3)],
    });
    expect(failed).toContain('2 more photos wait on this page and were not sent.');
  });
  it('says several are attached only when the server lists every one of them', () => {
    const notice = { kind: 'attached', evidenceId: E1, before: [E2] } as const;
    expect(noticeWords(notice, view(), false).body).toContain('does not show all of them yet');
    expect(noticeWords(notice, view(), true).body).toContain('being read again');
  });
  it('a chosen photo never vanishes without a word when adding closes', () => {
    expect(render({ screen: ready({ canAdd: false }), picked: chosen(1) })).toContain(
      'It was not sent.',
    );
  });
  it('several photos that cannot be added are counted, not called one', () => {
    const html = render({
      screen: ready({ canAdd: false }),
      picked: chosen(1),
      more: [chosen(2), chosen(3)],
    });
    expect(html).toContain('3 photos you chose are still on this page. They were not sent.');
  });
  it('after an earlier photo was attached, nothing says that nothing was sent', () => {
    const place = { at: 3, of: 4 };
    const offline = render({
      attempt: attempt({ failed: { problem: 'offline', fields: [] } }),
      place,
    });
    expect(offline).toContain('You are offline, so this photo was not sent');
    expect(offline).toContain('Fixora already attached 2 photos of this sending.');
    expect(offline).not.toMatch(/nothing was sent/i);
    const refused = render({
      attempt: attempt({ failed: { problem: 'file_refused', fields: [], local: true } }),
      place: { at: 2, of: 4 },
    });
    expect(refused).toContain('This photo was not sent: this device');
    expect(refused).toContain('Fixora already attached 1 photo of this sending.');
    expect(refused).not.toMatch(/nothing was sent/i);
    // the first photo of a sending: nothing was sent is the truth
    const first = render({
      attempt: attempt({ failed: { problem: 'offline', fields: [] } }),
      place: { at: 1, of: 4 },
    });
    expect(first).toContain(PROBLEM_TITLES.offline);
    expect(count(first, 'evidence-attached-before')).toBe(0);
  });
  it('what is said aloud counts the photos too', () => {
    const place = { at: 2, of: 3 };
    expect(announcementOf('uploading', attempt(), undefined, place)).toMatch(/^Photo 2 of 3\. /);
    expect(
      announcementOf(
        'idle',
        attempt({ failed: { problem: 'offline', fields: [] } }),
        undefined,
        place,
      ),
    ).toBe('Photo 2 of 3. You are offline, so this photo was not sent');
    expect(
      announcementOf('idle', undefined, { kind: 'attached', evidenceId: E1, before: [E2, E3] }),
    ).toBe('Fixora confirmed 3 photos are attached.');
  });
  it('photos that were not taken are counted, for both reasons at once', () => {
    const both = noticeWords({ kind: 'no_type', count: 1, over: 1 }, view(), false);
    expect(both.title).toBe('This file cannot be sent');
    expect(both.body).toContain('1 more was left out. Up to 4 can wait on this page at a time.');
    expect(noticeWords({ kind: 'no_type', count: 2, over: 0 }, view(), false)).toEqual({
      title: '2 files cannot be sent',
      body: 'This device did not say what type of files they are, so they cannot be sent. Choose photos saved by the camera.',
    });
    expect(noticeWords({ kind: 'too_many', over: 3 }, view(), false).body).toContain(
      '3 more were left out.',
    );
  });
  it('counts per kind only what the server lists as attached', () => {
    const html = render();
    expect(html).toContain('<span>Before work</span> <strong>1</strong>');
    expect(html).toContain('<span>After work</span> <strong>0</strong>');
  });
});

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
    // several photos can be chosen at once; the camera takes one at a time
    expect(html).toMatch(/id="evidence-file"[^>]*multiple/);
    expect(html).not.toMatch(/id="evidence-camera"[^>]*multiple/);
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

  it('review n7: after the attach the notice and the list agree: "listed" only once the read lists it', () => {
    // the read lists E1 as attached: the notice says it is listed
    const listed = render({ notice: { kind: 'attached', evidenceId: E1 } });
    expect(count(listed, 'evidence-result')).toBe(1);
    expect(listed).toContain('Photo attached. Fixora confirmed it.');
    expect(listed).toContain('It is listed under Photos on this job as Fixora holds it.');
    // the re-read is running: the notice says the list is being read again
    const reading = render({ notice: { kind: 'attached', evidenceId: E1 }, refreshing: true });
    expect(reading).toContain('Fixora confirmed the photo is attached');
    expect(reading).toContain('The list of photos is being read again.');
    expect(reading).not.toContain('It is listed under Photos');
    // the read does not list it (or the re-read failed): the notice says so, never "listed"
    for (const html of [
      render({ notice: { kind: 'attached', evidenceId: E2 } }),
      render({
        notice: { kind: 'attached', evidenceId: E1 },
        screen: ready({ items: [] }),
        rereadFailed: true,
      }),
    ]) {
      expect(html).toContain(
        'The list below does not show it yet. Read the photos again to check.',
      );
      expect(html).not.toContain('It is listed under Photos');
    }
  });

  it('review m4: a read naming another work order says the photo was removed and nothing was attached', () => {
    const html = render({ notice: { kind: 'work_order_changed' } });
    expect(html).toContain('This job now has another work order');
    expect(html).toContain('nothing was attached to the new one');
  });

  it('review m2: a file refused on this device says nothing was sent and names the server limits', () => {
    const html = render({
      attempt: attempt({ failed: { problem: 'file_refused', fields: [], local: true } }),
    });
    expect(count(html, 'evidence-refused-here')).toBe(1);
    expect(html).toContain('Nothing was sent');
    expect(html).toContain('Fixora takes JPEG, PNG, HEIC photos of up to 20 MB each.');
    expect(count(html, 'evidence-retry')).toBe(0);
    // the server's own refusal of the same kind does not claim nothing was sent
    const server = render({
      attempt: attempt({ failed: { problem: 'file_refused', fields: [] } }),
    });
    expect(count(server, 'evidence-refused-here')).toBe(0);
  });

  it('review m1: with no upload available no open slot offers Check with Fixora', () => {
    expect(count(render({ screen: ready({ limits: null }) }), 'evidence-check')).toBe(0);
    expect(count(render({ uploadOffered: false }), 'evidence-check')).toBe(0);
    expect(count(render(), 'evidence-check')).toBe(1);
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
    expect(announcementOf('idle', undefined, { kind: 'attached', evidenceId: E1 })).toBe(
      'Fixora confirmed the photo is attached.',
    );
    expect(announcementOf('idle', undefined, undefined)).toBe('');
  });
});
