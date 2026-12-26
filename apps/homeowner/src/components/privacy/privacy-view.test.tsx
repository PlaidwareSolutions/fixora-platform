import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { CONSENT_TYPES } from '../../lib/privacy/copy';
import { PrivacyView, type PrivacyViewProps } from './privacy-view';
import { PLACEHOLDER } from '../placeholder';

const noop = () => undefined;
const base: PrivacyViewProps = {
  consents: CONSENT_TYPES.map((consent_type) => ({ consent_type, status: 'NOT_GRANTED' })),
  history: [],
  accountStatus: 'ACTIVE',
  deletion: null,
  pending: undefined,
  stepUp: false,
  notice: undefined,
  failure: null,
  onGrant: noop,
  onWithdraw: noop,
  onClose: noop,
  onRequestDeletion: noop,
  onCancelDeletion: noop,
};
const render = (props: Partial<PrivacyViewProps> = {}): string =>
  renderToStaticMarkup(<PrivacyView {...base} {...props} />);

describe('FIX-ID-006 Part A privacy screen', () => {
  it('AC-01: shows all five consents with state and history, each with its own action', () => {
    const html = render({
      consents: [
        { consent_type: 'media_capture', status: 'GRANTED' },
        { consent_type: 'marketing', status: 'WITHDRAWN' },
      ],
      history: [
        { consent_type: 'media_capture', status: 'GRANTED', recorded_at: '2026-11-01T10:00:00Z' },
        { consent_type: 'marketing', status: 'GRANTED', recorded_at: '2026-11-01T10:00:00Z' },
        { consent_type: 'marketing', status: 'WITHDRAWN', recorded_at: '2026-11-02T10:00:00Z' },
      ],
    });
    for (const type of CONSENT_TYPES) expect(html).toContain(`data-consent="${type}"`);
    expect(html).toContain('Withdraw Photos and video');
    expect(html).toContain('Give Marketing messages');
    expect(html).toContain('Give Audio narration');
    expect(html).toContain('Given on');
    expect(html).toContain('Withdrawn on');
  });

  it('AC-11: every section ends its explanation with the placeholder mark, once', () => {
    const html = render();
    const sections = html.split('<section').slice(1);
    expect(sections.length).toBeGreaterThanOrEqual(3);
    for (const section of sections) expect(section.split(PLACEHOLDER).length - 1, section).toBe(1);
  });

  it('shows the deletion states: none, requested with cancel, due without cancel, completed', () => {
    expect(render()).toContain('Request deletion');
    const requested = render({ deletion: { state: 'REQUESTED' } });
    expect(requested).toContain('Cancel the deletion request');
    expect(requested).not.toContain('>Request deletion<');
    const due = render({ deletion: { state: 'DUE' } });
    expect(due).toContain('can no longer be cancelled here');
    expect(due).not.toContain('Cancel the deletion request');
    expect(render({ deletion: { state: 'COMPLETED' } })).toContain('request is complete');
    expect(render({ deletion: { state: 'CANCELLED' } })).toContain('Request deletion');
  });

  it('AC-02: the step-up panel shows when the server asked for a fresh sign-in', () => {
    const html = render({ stepUp: true });
    expect(html).toContain('Sign in again to continue');
    expect(html).toContain('role="alert"');
    expect(render()).not.toContain('Sign in again to continue');
  });

  it('a closed account shows no consent or close action (the server refuses them) and can ask for deletion', () => {
    const html = render({ accountStatus: 'CLOSED' });
    expect(html).toContain('Your account is closed');
    expect(html).not.toContain('Close my account');
    expect(html).not.toContain('data-consent=');
    // with no request open (a closed account always has one, unless cancelled) it can ask again
    expect(html).toContain('Request deletion');
  });

  it('a closed account shows the deletion request its closure opened, with cancel while it is only requested', () => {
    const requested = render({ accountStatus: 'CLOSED', deletion: { state: 'REQUESTED' } });
    expect(requested).toContain('Closing your account opened a deletion request');
    expect(requested).toContain('Cancel the deletion request');
    expect(requested).toContain('does not reopen');
    const due = render({ accountStatus: 'CLOSED', deletion: { state: 'DUE' } });
    expect(due).not.toContain('Cancel the deletion request');
    const cancelled = render({ accountStatus: 'CLOSED', deletion: { state: 'CANCELLED' } });
    expect(cancelled).toContain('was cancelled');
    // no dead end: a closed holder can ask again (HIGH review finding 2)
    expect(cancelled).toContain('Request deletion');
  });

  it('FIX-ID-006 Part C: the export section offers a request, shows preparing, ready with a download, failed and expired states', () => {
    expect(render()).not.toContain('Get a copy of your data'); // not wired by the caller: nothing shown
    const none = render({ dataExport: null });
    expect(none).toContain('Get a copy of your data');
    expect(none).toContain('Request a copy');
    expect(none).not.toContain('Download my copy');
    const preparing = render({ dataExport: { state: 'PREPARING' } });
    expect(preparing).toContain('being prepared');
    expect(preparing).not.toContain('Request a copy');
    expect(preparing).not.toContain('Download my copy');
    const ready = render({ dataExport: { state: 'READY' } });
    expect(ready).toContain('Download my copy');
    expect(ready).toContain('Request a new copy');
    const failed = render({ dataExport: { state: 'FAILED' } });
    expect(failed).toContain('Nothing partial is offered');
    expect(failed).not.toContain('Download my copy');
    expect(render({ dataExport: { state: 'EXPIRED' } })).toContain('no longer available');
    // a closed account can still ask for a copy
    expect(render({ accountStatus: 'CLOSED', dataExport: null })).toContain('Request a copy');
  });

  it('disables every action while one is in flight', () => {
    const html = render({ pending: 'close' });
    expect(html).toContain('disabled=""');
    expect(html).not.toMatch(/<button type="button">/);
  });

  it('the copy states no period, deadline or right (nothing invented)', () => {
    const copy = readFileSync(join(__dirname, '../../lib/privacy/copy.ts'), 'utf8');
    expect(copy).not.toMatch(/\b\d+\s*(day|days|hour|hours|week|weeks|month|months|year)\b/i);
  });
});
