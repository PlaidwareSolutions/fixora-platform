import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { render, testServices } from '../../lib/test-services';
import { AppInfo } from './pwa-notices';
import { InstallOfferView, UpdateNoticeView } from './pwa-views';

/** FIX-HO-018 component tests (T-UI-*): the notices' states, labels and actions. */

const noop = () => undefined;

describe('UpdateNoticeView', () => {
  it('renders nothing when there is nothing to say', () => {
    expect(
      renderToStaticMarkup(<UpdateNoticeView notice="none" onUpdate={noop} onDismiss={noop} />),
    ).toBe('');
  });

  it('offers "Update now" and "Not now" for a ready build, announced politely (T-UI-1)', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="ready" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toContain('data-state="ready"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-labelledby="pwa-update-title"');
    expect(html).toContain('A new version of Fixora is ready');
    expect(html).toContain('Update now');
    expect(html).toContain('Not now');
  });

  it('a required update has no "Not now" and says unsent work must be entered again (T-UI-2)', () => {
    const html = renderToStaticMarkup(
      <UpdateNoticeView notice="required" onUpdate={noop} onDismiss={noop} />,
    );
    expect(html).toContain('Update Fixora to continue');
    expect(html).toContain('entered again');
    expect(html).not.toContain('Not now');
  });

  it('a build updated elsewhere offers a reload; applying shows no button', () => {
    expect(
      renderToStaticMarkup(
        <UpdateNoticeView notice="updated_elsewhere" onUpdate={noop} onDismiss={noop} />,
      ),
    ).toContain('Reload now');
    expect(
      renderToStaticMarkup(<UpdateNoticeView notice="applying" onUpdate={noop} onDismiss={noop} />),
    ).not.toContain('<button');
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
  });
});
