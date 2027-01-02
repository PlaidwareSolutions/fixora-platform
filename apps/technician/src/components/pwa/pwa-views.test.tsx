import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { UpdateNotice } from '../../lib/pwa/update-controller';
import { AppInfoView, LocalStateNoticeView, UpdateNoticeView } from './pwa-views';

/** FIX-TECH-015 component tests (T-UI-*): the notices' states, labels and actions. */

const noop = () => undefined;

describe('UpdateNoticeView', () => {
  it('always renders the status region, empty when there is nothing to say (T-UI-0)', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="none" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toBe(
      '<div data-pwa="update" data-pwa-state="none"><div aria-live="polite" aria-atomic="true" id="pwa-update-status" tabindex="-1"></div></div>',
    );
  });

  it('offers "Update now" and "Not now" for a ready build (T-UI-1)', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="ready" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toContain('A new version of Fixora Technician is ready');
    expect(html).toContain('Update now');
    expect(html).toContain('Not now');
  });

  it('a pending queue: the build is announced with NO update button (T-UI-2, AC-2)', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="ready_pending" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toContain('data-pwa-state="ready_pending"');
    expect(html).toContain(
      'changes kept on this device and words Fixora did not save wait until you have sent or removed them',
    );
    expect(html).not.toContain('Update now');
    expect(html).not.toContain('Reload now');
    expect(html).toContain('Not now');
  });

  it('another tab’s update offers "Reload now" and says this page sends nothing until then (T-UI-3, D7)', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="updated_elsewhere" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toContain('Reload now');
    expect(html).toContain('this page does not send the changes kept on this device');
  });

  it('a replaced build on a critical page is said, with NO button (T-UI-3b, review m1)', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="updated_elsewhere_held" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toContain('This page does not send the changes kept on this device');
    expect(html).not.toContain('<button');
  });

  it('the pending notice covers queued changes and words not saved (review M1, second review m-c)', () => {
    expect(
      renderToStaticMarkup(
        <UpdateNoticeView notice="ready_pending" onUpdate={noop} onDismiss={noop} />,
      ),
    ).toContain('words Fixora did not save wait until you have sent or removed them');
  });

  it('a replaced build while words wait in memory: a warning and NO reload button (T-UI-3c, second review m-d)', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="updated_elsewhere_words" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toContain('reloading it would drop them');
    expect(html).not.toContain('<button');
  });

  it('a reload waiting for words says so, with no button (T-UI-3d, narrow review 1)', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="applying_words" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toContain('Nothing reloads while this page holds words Fixora did not save');
    expect(html).not.toContain('reload in a moment');
    expect(html).not.toContain('<button');
  });

  it('applying shows no button; a held reload says it waits', () => {
    for (const notice of ['applying', 'applying_held'] as const) {
      const html = renderToStaticMarkup(
        <UpdateNoticeView notice={notice} onUpdate={noop} onDismiss={noop} />,
      );
      expect(html, notice).not.toContain('<button');
    }
    expect(
      renderToStaticMarkup(
        <UpdateNoticeView notice="applying_held" onUpdate={noop} onDismiss={noop} />,
      ),
    ).toContain('when you leave this page');
  });

  it('a device that cannot be read: the update waits, and nothing is claimed to wait here', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="ready_unread" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toContain('cannot show right now whether changes you wrote are waiting');
    expect(html).toContain('close every tab of the app and open it again');
    expect(html).not.toContain('sent or removed');
    expect(html).not.toContain('Update now');
  });

  it('never uses the app-wide state selectors (the FIX-HO-018 battery regression)', () => {
    const notices: UpdateNotice[] = [
      'none',
      'ready',
      'ready_pending',
      'ready_unread',
      'updated_elsewhere',
      'updated_elsewhere_held',
      'updated_elsewhere_words',
      'applying',
      'applying_held',
      'applying_words',
    ];
    for (const notice of notices) {
      const html = renderToStaticMarkup(
        <UpdateNoticeView notice={notice} onUpdate={noop} onDismiss={noop} />,
      );
      expect(html, notice).not.toMatch(/data-state=|role="status"|class="state/);
    }
    const local = renderToStaticMarkup(
      <LocalStateNoticeView
        outcome={{ recordsRemoved: 1, changesRemoved: 1 }}
        onAcknowledge={noop}
      />,
    );
    expect(local).not.toMatch(/data-state=|role="status"|class="state/);
  });
});

describe('LocalStateNoticeView', () => {
  it('renders nothing when nothing was rejected', () => {
    expect(
      renderToStaticMarkup(
        <LocalStateNoticeView
          outcome={{ recordsRemoved: 0, changesRemoved: 0 }}
          onAcknowledge={noop}
        />,
      ),
    ).toBe('');
  });

  it('says what was rejected, counted, not sent and no longer kept, with "Got it" (T-UI-4, AC-2)', () => {
    const counted = renderToStaticMarkup(
      <LocalStateNoticeView
        outcome={{ recordsRemoved: 0, changesRemoved: 2 }}
        onAcknowledge={noop}
      />,
    );
    expect(counted).toContain('Some work on this device could not be used');
    expect(counted).toContain('2 changes waiting to be sent kept on this device');
    expect(counted).toContain('Nothing of it was sent to Fixora');
    expect(counted).toContain('Got it');
    const one = renderToStaticMarkup(
      <LocalStateNoticeView
        outcome={{ recordsRemoved: 1, changesRemoved: 1 }}
        onAcknowledge={noop}
      />,
    );
    expect(one).toContain('1 change waiting to be sent, and other work,');
    const records = renderToStaticMarkup(
      <LocalStateNoticeView
        outcome={{ recordsRemoved: 3, changesRemoved: 0 }}
        onAcknowledge={noop}
      />,
    );
    expect(records).toContain('Work kept on this device');
  });
});

describe('AppInfoView', () => {
  it('shows the section 11 identity and how to install, collapsed (T-UI-5, AC-1)', () => {
    const html = renderToStaticMarkup(
      <AppInfoView
        version="abc123"
        buildId="bXYZ"
        deployedAt="2026-11-29T10:00:00.000Z"
        apiContractRange=">=1.0.0 <2.0.0"
      />,
    );
    expect(html).toContain('<summary>About this app</summary>');
    for (const text of ['abc123', 'bXYZ', '2026-11-29T10:00:00.000Z', '&gt;=1.0.0 &lt;2.0.0']) {
      expect(html).toContain(text);
    }
    expect(html).toContain('Add to Home Screen');
    expect(html).not.toContain('<details open');
  });
});
