import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ToDoView } from './to-do';

const NOTHING = 'Nothing is waiting for your company&#x27;s agreement';
const ITEM = {
  key: 'k',
  href: '/insurance',
  icon: 'shield',
  title: 'Add your insurance',
  note: 'n',
};
const view = (
  phase: 'loading' | 'complete' | 'incomplete',
  items: readonly (typeof ITEM)[] = [],
): string =>
  renderToStaticMarkup(<ToDoView phase={phase} items={items} onRetry={() => undefined} />);

describe('the to-do list view', () => {
  it('shows each item as a link to its page', () => {
    const markup = view('complete', [ITEM]);
    expect(markup).toContain('href="/insurance"');
    expect(markup).toContain('Add your insurance');
    expect(markup).not.toContain(NOTHING);
    expect(markup).not.toContain('Try again');
  });

  it('says nothing is waiting only when every read was answered', () => {
    expect(view('complete')).toContain(NOTHING);
    expect(view('loading')).not.toContain(NOTHING);
    expect(view('incomplete')).not.toContain(NOTHING);
  });

  it('says only what was checked, and where to see whether a technician can take jobs', () => {
    const markup = view('complete');
    expect(markup.replace(/<[^>]+>/g, '')).toContain(
      'agreement, credentials, insurance or service areas. Open a technician to see whether they can take jobs.',
    );
    expect(markup).toContain('href="/technicians"');
    expect(markup).not.toContain('waiting for you right now');
  });

  it('after a failed read keeps what was found, says the check is not complete and offers a retry', () => {
    const markup = view('incomplete', [ITEM]);
    expect(markup).toContain('href="/insurance"');
    expect(markup).toContain('We could not check everything just now.');
    expect(markup).toContain('Try again');
  });
});
