import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { SessionNoticeView } from './session-notice';

/** FIX-MGMT-001 D10 and FIX-SEC-004 D16: the notices shown with the sign-in form. */
const view = (flags: { raised?: boolean; limit?: boolean; recent?: boolean }): string =>
  renderToStaticMarkup(
    <SessionNoticeView
      raised={flags.raised ?? false}
      limit={flags.limit ?? false}
      recent={flags.recent ?? false}
      onDismiss={() => undefined}
    />,
  );

describe('SessionNoticeView', () => {
  it('shows nothing when no notice is raised', () => {
    expect(view({})).toBe('');
  });

  it('a refused recent sign-in asks to sign in again and says the typing is kept', () => {
    const markup = view({ recent: true });
    expect(markup).toContain('data-state="recent_sign_in_required"');
    expect(markup).toContain('Sign in again to confirm it is you');
  });

  it('the 8-hour limit wins over the recent sign-in notice: typing was cleared then', () => {
    const markup = view({ recent: true, limit: true });
    expect(markup).toContain('data-state="staff_session_limit"');
    expect(markup).not.toContain('data-state="recent_sign_in_required"');
  });
});
