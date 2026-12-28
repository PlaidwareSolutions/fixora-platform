import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import ErrorPage from './error';
import NotFoundPage from './not-found';

describe('the page shown when a page could not be drawn', () => {
  it('says so once, as an alert with a heading, and shows nothing of the error', () => {
    const markup = renderToStaticMarkup(
      <ErrorPage error={new Error('secret detail 42')} reset={() => undefined} />,
    );
    expect(markup).toContain('role="alert"');
    expect(markup.match(/<h1>/g)).toHaveLength(1);
    expect(markup).toContain('contact Fixora support');
    expect(markup).not.toContain('secret detail');
  });

  it('tries again from its one button', () => {
    const reset = vi.fn();
    const buttons: ReactElement<{ onClick?: () => void; children?: unknown }>[] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (typeof node === 'object' && node !== null && 'props' in node) {
        const element = node as ReactElement<{ onClick?: () => void; children?: unknown }>;
        if (element.type === 'button') buttons.push(element);
        walk(element.props.children);
      }
    };
    walk(ErrorPage({ error: new Error('x'), reset }));
    expect(buttons).toHaveLength(1);
    buttons[0]?.props.onClick?.();
    expect(reset).toHaveBeenCalledTimes(1);
  });
});

describe('the page of an address this app does not serve', () => {
  it('says so with one heading and leads back to the dashboard', () => {
    const markup = renderToStaticMarkup(<NotFoundPage />);
    expect(markup.match(/<h1>/g)).toHaveLength(1);
    expect(markup).toContain('We could not find that page');
    expect(markup).toContain('href="/dashboard"');
  });
});
