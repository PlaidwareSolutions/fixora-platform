import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CreatePanel, LinkLostPanel, LinkPanel } from './invite-technician';

const LINK =
  'https://contractor.example.test/organization-invitations/accept#token=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';

describe('the invitation panels (FIX-CON-004)', () => {
  it('says before anything is created not to send the link yet, and that Fixora does not email it', () => {
    const markup = renderToStaticMarkup(
      <CreatePanel
        working={false}
        email="sam@example.test"
        onEmail={() => undefined}
        onCreate={() => undefined}
      />,
    );
    expect(markup).toContain('do not send this link to anyone yet');
    expect(markup).toContain('Fixora does not email the link');
    expect(markup).toContain('Create invitation');
    expect(markup).toContain('That link no longer');
  });

  it('cannot be created without a complete email address', () => {
    const panel = (email: string) =>
      renderToStaticMarkup(
        <CreatePanel
          working={false}
          email={email}
          onEmail={() => undefined}
          onCreate={() => undefined}
        />,
      );
    for (const email of ['', 'sam', 'sam@example.test, kim@example.test']) {
      expect(panel(email)).toContain('disabled=""');
    }
    expect(panel('sam@example.test')).not.toContain('disabled=""');
  });

  it('shows the link in a read-only field with the server expiry and says it is shown once', () => {
    const markup = renderToStaticMarkup(
      <LinkPanel
        link={LINK}
        email="sam@example.test"
        expiresAt="2026-11-16T00:00:00.000Z"
        copied={false}
        copyFailed={false}
        onCopy={() => undefined}
        onDone={() => undefined}
      />,
    );
    expect(markup).toContain('readOnly=""');
    expect(markup).toContain(`value="${LINK}"`);
    expect(markup).toContain('sam@example.test');
    expect(markup).toContain('only once');
    expect(markup).toContain('expires on Nov 16, 2026');
    expect(markup).toContain('Copy link');
    expect(markup).toContain('Done, I have copied the link');
    expect(markup).toContain('do not send this link to anyone yet');
  });

  it('says so when copying was not possible', () => {
    const markup = renderToStaticMarkup(
      <LinkPanel
        link={LINK}
        email="sam@example.test"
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
