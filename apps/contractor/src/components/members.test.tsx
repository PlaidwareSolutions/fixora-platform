import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { removalRefusal, roleWords } from '../lib/members';
import { MemberRow } from './members';

const MEMBER = {
  organization_membership_id: '77777777-7777-4777-8777-777777777777',
  user_id: 'abcdef01-2222-4222-8222-222222222222',
  started_at: '2026-11-01T00:00:00.000Z',
  role_keys: ['technician'],
} as const;

const noop = () => undefined;
const row = (over: Partial<Parameters<typeof MemberRow>[0]> = {}) =>
  renderToStaticMarkup(
    <MemberRow
      member={MEMBER}
      isSelf={false}
      confirming={false}
      pending={false}
      refusal={undefined}
      onAsk={noop}
      onCancel={noop}
      onConfirm={noop}
      {...over}
    />,
  );

describe('the member row (FIX-CON-004)', () => {
  it('shows an opaque reference, the role in words and the join date, with a remove button', () => {
    const markup = row();
    expect(markup).toContain('Member abcdef01');
    expect(markup).toContain('Technician');
    expect(markup).toContain('since 2026-11-01');
    expect(markup).toContain('Remove member abcdef01');
    expect(markup).not.toContain('Yes, remove');
  });

  it('asks before removing and names the consequence', () => {
    const markup = row({ confirming: true });
    expect(markup).toContain('Their access to the company ends on their next request.');
    expect(markup).toContain('Yes, remove');
    expect(markup).toContain('Keep');
  });

  it('warns on the person own row', () => {
    const markup = row({ isSelf: true, confirming: true });
    expect(markup).toContain('data-testid="member-self"');
    expect(markup).toContain('ends your own access');
  });

  it('shows a refusal in an alert', () => {
    expect(row({ refusal: 'The last administrator cannot be removed.' })).toContain('role="alert"');
  });

  it('shows an unknown role key as "Other role", never raw', () => {
    const markup = row({ member: { ...MEMBER, role_keys: ['future_role'] } });
    expect(markup).toContain('Other role');
    expect(markup).not.toContain('future_role');
    expect(roleWords('toString')).toBe('Other role');
  });
});

describe('the removal refusals', () => {
  const api = (code: string) => ({
    kind: 'api' as const,
    status: 409,
    code,
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'c',
  });
  it('names the two stable codes the route gives', () => {
    expect(removalRefusal(api('IDENTITY_ORGANIZATION_ADMIN_REQUIRED'))).toBe('last_administrator');
    expect(removalRefusal(api('IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND'))).toBe('already_gone');
    expect(removalRefusal(api('OTHER'))).toBeUndefined();
    expect(removalRefusal({ kind: 'network', correlationId: 'c' })).toBeUndefined();
  });
});
