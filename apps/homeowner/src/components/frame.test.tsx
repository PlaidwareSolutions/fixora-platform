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
    expect(html).toMatch(/How it works<\/h2><p><strong[^>]*>Placeholder — not for release\./);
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
