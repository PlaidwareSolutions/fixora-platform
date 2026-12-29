import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { allReads, readOf } from '../lib/property-dashboard/read-started';
import { StateView } from './state-view';
import { TryAgain } from './try-again';

describe('TryAgain', () => {
  it('names the words it belongs to and says what became of a press in one polite region', () => {
    const html = renderToStaticMarkup(<TryAgain onRetry={() => undefined} about="words" />);
    expect(html).toContain('aria-describedby="words"');
    expect(html.match(/aria-live=/g)).toHaveLength(1);
    expect(renderToStaticMarkup(<TryAgain inRegion onRetry={() => undefined} />)).not.toContain(
      'aria-live=',
    );
  });
});

describe('readOf and allReads', () => {
  it('follows only what says that a read was started', () => {
    expect(readOf(undefined)).toBeUndefined();
    expect(readOf(Promise.resolve())).toBeUndefined();
    const read = { answered: Promise.resolve() };
    expect(readOf(read)).toBe(read);
  });

  it('is answered when the last of several reads is', async () => {
    let settle = (): void => undefined;
    const slow = {
      answered: new Promise<void>((done) => {
        settle = done;
      }),
    };
    let ended = false;
    const all = allReads([{ answered: Promise.resolve() }, slow, undefined]).answered.then(() => {
      ended = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(ended).toBe(false);
    settle();
    await all;
    expect(ended).toBe(true);
  });
});

describe('StateView after a change', () => {
  it('tells a change that is not allowed from a page that cannot be opened', () => {
    expect(renderToStaticMarkup(<StateView state="forbidden" />)).toContain(
      'cannot open this page',
    );
    const change = renderToStaticMarkup(<StateView state="forbidden" change />);
    expect(change).toContain('You cannot make this change');
    expect(change).not.toContain('open this page');
  });

  it('never tells the person to reload: the installed app has no such control', () => {
    const html = renderToStaticMarkup(<StateView state="key_reused" />);
    expect(html).not.toMatch(/reload|refresh/i);
    expect(html).toContain('may already have gone through');
  });
});
