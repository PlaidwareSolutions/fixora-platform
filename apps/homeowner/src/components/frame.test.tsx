import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

let status = 'signed_out';
vi.mock('../lib/app-context', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSessionStatus: () => status,
  // a server render reads no raised notice
  useNotice: () => status === 'unavailable',
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ replace: () => undefined, push: () => undefined }),
}));

import EntryPage from '../app/page';
import SupportPage from '../app/support/page';
import { render, scriptedProvider, testServices } from '../lib/test-services';
import { CaseState } from './diagnose/case-state';
import { StartView } from './diagnose/diagnose-views';
import { MenuLabel } from './main-menu';
import { StateView } from './state-view';

describe('the entry page', () => {
  it('says what stands in the way of signing in before its button', () => {
    status = 'unavailable';
    const { services } = testServices();
    const html = render(services, <EntryPage />);
    status = 'signed_out';
    const button = html.indexOf('href="/sign-in"');
    const warned = html.indexOf('data-state="provider_session_may_be_live"');
    const down = html.indexOf('data-state="provider_unavailable"');
    expect(warned).toBeGreaterThan(-1);
    expect(down).toBeGreaterThan(-1);
    expect(button).toBeGreaterThan(warned);
    expect(button).toBeGreaterThan(down);
  });

  it('shows neither when nothing is wrong, and marks its undecided words', () => {
    const html = render(testServices(scriptedProvider()).services, <EntryPage />);
    expect(html).not.toContain('data-state=');
    expect(html).toMatch(
      /<h2 id="how">[\s\S]*role="note"[\s\S]*Test version: do not use with real data<\/summary><p>Placeholder — not for release\.<\/p>/,
    );
  });
});

it('the support page marks its undecided contact words', () => {
  const html = render(testServices().services, <SupportPage />);
  // a number kept for fiction and an address no mail can reach, and neither can be called or written to
  expect(html).toMatch(/\(\d{3}\) 555-01\d\d/);
  expect(html).toContain('@fixora.example');
  expect(html).not.toMatch(/tel:|mailto:/);
  expect(html).toMatch(
    /Contact us<\/h2>[\s\S]*not open yet\. <small[^>]*>\(Placeholder\)<\/small><\/p><\/section>/,
  );
});

describe('a state that takes the whole page', () => {
  it('offers the start page where the page itself cannot be opened', () => {
    for (const state of ['not_found', 'forbidden'] as const) {
      const html = renderToStaticMarkup(<StateView state={state} pageHeading="Page" />);
      expect(html, state).toContain('<a href="/home">Go to the start page</a>');
    }
  });

  it('names a reference only when it shows one', () => {
    const none = renderToStaticMarkup(<StateView state="unexpected" />);
    expect(none).not.toContain('reference');
    expect(none).toContain('href="/support"');
    const one = renderToStaticMarkup(<StateView state="unexpected" reference="ref-1" />);
    expect(one).toContain('with the reference below');
    expect(one).toContain('ref-1');
  });
});

describe('the Menu button', () => {
  const label = (unread: number | undefined, open: number | undefined) =>
    renderToStaticMarkup(<MenuLabel unread={unread} open={open} />);
  it('says the numbers of the entries it hides, and nothing when there are none', () => {
    expect(label(2, 1)).toContain('>3</span>');
    expect(label(2, 1)).toContain(', 2 unread notifications, 1 open service<');
    expect(label(1, undefined)).toContain(', 1 unread notification<');
    expect(label(undefined, 0)).toBe('Menu');
  });
});

describe('the diagnosis steps', () => {
  const words = (state: 'not_found' | 'forbidden') =>
    renderToStaticMarkup(<CaseState state={state} pageHeading="Progress" />).replace(
      / data-state="[a-z_]+"/,
      '',
    );

  it('without a readable case, say what to do and never that a case exists', () => {
    expect(words('not_found')).toContain('Start a diagnosis first');
    expect(words('not_found')).toContain(
      '<a class="button" href="/diagnose">Start a diagnosis</a>',
    );
    expect(words('forbidden')).toBe(words('not_found'));
  });

  it('another failure keeps its own words and its retry', () => {
    const html = renderToStaticMarkup(
      <CaseState state="unavailable" pageHeading="Progress" onRetry={() => undefined} />,
    );
    expect(html).toContain('data-state="unavailable"');
    expect(html).toContain('Try again');
    expect(html).not.toContain('Start a diagnosis first');
  });

  it('the start page names the homes without their record status', () => {
    const html = renderToStaticMarkup(
      <StartView
        items={[{ propertyId: 'p1', address: '1 Test Lane', status: 'Draft' }]}
        selected="p1"
        onSelect={() => undefined}
        onStart={() => undefined}
        busy={false}
      />,
    );
    expect(html).toContain('1 Test Lane');
    expect(html).not.toContain('Draft');
  });
});
