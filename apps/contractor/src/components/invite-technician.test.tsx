import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CreatePanel, LinkLostPanel, LinkPanel } from './invite-technician';

const LINK =
  'https://contractor.example.test/organization-invitations/accept#token=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';

describe('the invitation panels (FIX-CON-004)', () => {
  it('says before anything is created who sends the link, and what the technician does with it', () => {
    const markup = renderToStaticMarkup(<CreatePanel working={false} onCreate={() => undefined} />);
    expect(markup).toContain('Fixora does not email the link. You copy it and send it yourself.');
    expect(markup).toContain('signs in with their own email address');
    expect(markup).not.toContain('do not send this link');
    expect(markup).toContain('Create invitation');
  });

  it('shows the link in a read-only field with the server expiry and says it is shown once', () => {
    const markup = renderToStaticMarkup(
      <LinkPanel
        link={LINK}
        expiresAt="2026-11-16T00:00:00.000Z"
        copied={false}
        copyFailed={false}
        onCopy={() => undefined}
        onDone={() => undefined}
      />,
    );
    expect(markup).toContain('readOnly=""');
    expect(markup).toContain(`value="${LINK}"`);
    expect(markup).toContain('only once');
    // OD-SEC-H-S1-01: the server refuses the person who made the link
    expect(markup).toContain('You made this link, so you cannot use it yourself.');
    expect(markup).toContain('expires on Nov 16, 2026');
    expect(markup).toContain('Copy link');
    expect(markup).toContain('Done, I have copied the link');
    expect(markup).toContain('Copy it now and send it to your technician yourself.');
    expect(markup).toContain('Your technician signs in with their own email address.');
    expect(markup).not.toContain('do not send this link');
  });

  it('says so when copying was not possible', () => {
    const markup = renderToStaticMarkup(
      <LinkPanel
        link={LINK}
        expiresAt="2026-11-16T00:00:00.000Z"
        copied={false}
        copyFailed
        onCopy={() => undefined}
        onDone={() => undefined}
      />,
    );
    expect(markup).toContain('select the link and copy it');
  });

  it('offers cancel-and-recreate, with no link, when the link cannot be shown again', () => {
    const markup = renderToStaticMarkup(
      <LinkLostPanel pending={false} onRecreate={() => undefined} />,
    );
    expect(markup).toContain('cannot be shown again');
    expect(markup).toContain('Cancel it and create a new link');
    expect(markup).not.toContain('token=');
    expect(markup).not.toContain('<input');
  });
});
