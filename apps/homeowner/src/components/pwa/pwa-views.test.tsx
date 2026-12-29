import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { render, testServices } from '../../lib/test-services';
import { AppInfo } from './pwa-notices';
import { InstallOfferView, UpdateNoticeView } from './pwa-views';

/** FIX-HO-018 component tests (T-UI-*): the notices' states, labels and actions. */

const noop = () => undefined;

describe('UpdateNoticeView', () => {
  it('always renders the status region, empty when there is nothing to say (T-UI-0, review m10)', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="none" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toBe(
      '<div data-pwa="update" data-pwa-state="none"><div aria-live="polite" aria-atomic="true" id="pwa-update-status" tabindex="-1"></div></div>',
    );
  });

  it('offers "Update now" and "Not now" for a ready build, in the same status region (T-UI-1)', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="ready" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toContain('data-pwa-state="ready"');
    expect(html).toContain(
      '<div aria-live="polite" aria-atomic="true" id="pwa-update-status" tabindex="-1"><h2>',
    );
    expect(html).toContain('A new version of Fixora is ready');
    expect(html).toContain('Update now');
    expect(html).toContain('Not now');
  });

  it('applying shows no button and its text can take focus; a held reload says it waits (T-UI-2, m5, m10)', () => {
    const applying = renderToStaticMarkup(
      <UpdateNoticeView notice="applying" onUpdate={noop} onDismiss={noop} />,
    );
    expect(applying).not.toContain('<button');
    expect(applying).toContain('tabindex="-1"');
    const held = renderToStaticMarkup(
      <UpdateNoticeView notice="applying_held" onUpdate={noop} onDismiss={noop} />,
    );
    expect(held).toContain('when you leave this page');
    expect(held).not.toContain('<button');
  });

  it('a build updated elsewhere offers a reload', () => {
    expect(
      renderToStaticMarkup(
        <UpdateNoticeView notice="updated_elsewhere" onUpdate={noop} onDismiss={noop} />,
      ),
    ).toContain('Reload now');
  });
});

describe('the PWA notices stay out of the app-wide selectors (battery regression 2026-11-24)', () => {
  it('never use data-state, role="status" or the state-view class, in any state', () => {
    const markup = [
      ...(['none', 'ready', 'updated_elsewhere', 'applying', 'applying_held'] as const).map(
        (notice) =>
          renderToStaticMarkup(
            <UpdateNoticeView notice={notice} onUpdate={noop} onDismiss={noop} />,
          ),
      ),
      ...(['prompt', 'ios_instructions'] as const).map((offer) =>
        renderToStaticMarkup(<InstallOfferView offer={offer} onInstall={noop} onDismiss={noop} />),
      ),
    ];
    for (const html of markup) {
      expect(html).not.toContain('data-state=');
      expect(html).not.toContain('role="status"');
      expect(html).not.toMatch(/class="state[ "]/);
      expect(html).toContain('data-pwa-state=');
    }
  });
});

describe('InstallOfferView', () => {
  it('renders nothing when there is no offer', () => {
    expect(
      renderToStaticMarkup(<InstallOfferView offer="none" onInstall={noop} onDismiss={noop} />),
    ).toBe('');
  });

  it('opens the browser prompt from an "Install" button, with "Not now" beside it (T-UI-3)', () => {
    const html = renderToStaticMarkup(
      <InstallOfferView offer="prompt" onInstall={noop} onDismiss={noop} />,
    );
    expect(html).toContain('Add Fixora to your home screen');
    expect(html).toContain('>Install<');
    expect(html).toContain('Not now');
  });

  it('on iOS gives the Share, Add to Home Screen steps and no Install button (T-UI-4)', () => {
    const html = renderToStaticMarkup(
      <InstallOfferView offer="ios_instructions" onInstall={noop} onDismiss={noop} />,
    );
    expect(html).toContain('Share');
    expect(html).toContain('Add to Home Screen');
    expect(html).not.toContain('>Install<');
    expect(html).toContain('Got it');
  });
});

describe('AppInfo', () => {
  it('shows the build identity on the support page (T-UI-5, AC-1)', () => {
    const { services } = testServices();
    const html = render(services, <AppInfo />);
    expect(html).toContain('About this app');
    expect(html).toContain('<dd>t</dd>');
    expect(html).toContain('&gt;=1.0.0 &lt;2.0.0');
    // what only support needs is folded away, the version is not
    const [shown = '', folded = ''] = html.split('<summary>Details for support</summary>');
    expect(shown).toContain('Version');
    expect(shown).not.toContain('Service connection');
    expect(shown).not.toContain('<details open');
    expect(folded).toContain('Service connection');
    expect(folded).toContain('Build');
  });
});
