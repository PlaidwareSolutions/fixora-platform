import type { CommandOutcome } from '@fixora/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CommandFailure } from './command-failure';

const refused = (unclear: boolean): Extract<CommandOutcome<unknown>, { ok: false }> => ({
  ok: false,
  state: 'forbidden',
  failure: {
    kind: 'api',
    status: 403,
    code: 'AUTH_FORBIDDEN',
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'ref-1',
  },
  intent: { idempotencyKey: 'k', correlationId: 'ref-1' },
  ...(unclear ? { unclear } : {}),
});

describe('CommandFailure', () => {
  it('says that the change was refused, not that the page cannot be opened', () => {
    const markup = renderToStaticMarkup(<CommandFailure failed={refused(false)} />);
    expect(markup).toContain('You cannot make this change');
    expect(markup).toContain('ref-1');
  });

  it('does not call it refused when an earlier try may have been carried out', () => {
    const markup = renderToStaticMarkup(<CommandFailure failed={refused(true)} />);
    expect(markup).not.toContain('You cannot make');
    expect(markup).toContain('may already have gone through');
  });

  it('a record that may have been added: sends the person to the list, not to another try', () => {
    const markup = renderToStaticMarkup(<CommandFailure failed={refused(true)} adds />);
    expect(markup).toContain('We could not confirm whether this was added');
    expect(markup).toContain('Check the list above before you send it again.');
    expect(markup).toContain('ref-1');
    // a clear refusal added nothing
    expect(renderToStaticMarkup(<CommandFailure failed={refused(false)} adds />)).toContain(
      'You cannot make this change',
    );
  });

  it('leaves what was typed to the form', () => {
    expect(
      renderToStaticMarkup(<CommandFailure failed={{ ...refused(false), state: 'validation' }} />),
    ).toBe('');
  });
});
