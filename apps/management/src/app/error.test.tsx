import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import ErrorPage from './error';
import GlobalError from './global-error';

/** `error.tsx` and `global-error.tsx` (FIX-OPSW-005 AC-14, hand-off M-5): static text, no error text, no data. */
describe('error pages', () => {
  const secret = new Error('SECRET stack text with a person name');
  const noop = (): void => undefined;

  it('the page error shows an alert and a retry and never the error', () => {
    const markup = renderToStaticMarkup(<ErrorPage error={secret} reset={noop} />);
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('Try again');
    expect(markup).not.toContain('SECRET');
  });

  it('the global error is a complete document with an alert and never the error', () => {
    const markup = renderToStaticMarkup(<GlobalError error={secret} reset={noop} />);
    expect(markup).toContain('<html lang="en">');
    expect(markup).toContain('role="alert"');
    expect(markup).not.toContain('SECRET');
  });
});
