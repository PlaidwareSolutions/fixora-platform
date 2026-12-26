import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { MemberLine, ReviewChange, RoleEditor } from './team';

const MEMBER = {
  organization_membership_id: '77777777-7777-4777-8777-777777777777',
  user_id: 'abcdef01-2222-4222-8222-222222222222',
  started_at: '2026-11-01T00:00:00.000Z',
  role_keys: ['technician'],
} as const;

const noop = () => undefined;

describe('the member line (FIX-CON-011)', () => {
  const line = (over: Partial<Parameters<typeof MemberLine>[0]> = {}) =>
    renderToStaticMarkup(
      <MemberLine member={MEMBER} identity="other" editable onEdit={noop} {...over} />,
    );

  it('shows an opaque reference, the role in words, the join date and a change button', () => {
    const markup = line();
    expect(markup).toContain('Member abcdef01');
    expect(markup).toContain('Technician');
    expect(markup).toContain('since Nov 1, 2026');
    expect(markup).toContain('Change roles of member abcdef01');
  });

  it('marks the person own row only when it is known to be theirs', () => {
    expect(line({ identity: 'self' })).toContain('data-testid="member-self"');
    expect(line({ identity: 'unknown' })).not.toContain('data-testid="member-self"');
  });

  it('offers no button for a member with a role the app cannot change, and says so', () => {
    const markup = line({
      editable: false,
      member: { ...MEMBER, role_keys: ['technician', 'future_role'] },
    });
    expect(markup).not.toContain('Change roles of member');
    expect(markup).toContain('data-testid="not-editable"');
    expect(markup).toContain('Technician, Other role');
    expect(markup).not.toContain('future_role');
  });
});

describe('the role editor', () => {
  const editor = (selection: Parameters<typeof RoleEditor>[0]['selection']) =>
    renderToStaticMarkup(
      <RoleEditor
        member={MEMBER}
        selection={selection}
        pending={false}
        onToggle={noop}
        onReview={noop}
        onCancel={noop}
      />,
    );

  it('offers exactly the two roles, labelled, with the held one checked', () => {
    const markup = editor(['technician']);
    expect(markup).toContain('>Administrator<');
    expect(markup).toContain('>Technician<');
    expect(markup).toMatch(/checked="" value="technician"/);
    expect(markup).not.toMatch(/checked="" value="contractor_admin"/);
    expect((markup.match(/type="checkbox"/g) ?? []).length).toBe(2);
  });

  it('disables the review until the selection is a real change, and explains an empty one', () => {
    expect(editor(['technician'])).toMatch(/<button type="submit" disabled=""/);
    expect(editor(['contractor_admin'])).not.toMatch(/<button type="submit" disabled=""/);
    const none = editor([]);
    expect(none).toContain('data-testid="role-needed"');
    expect(none).toMatch(/<button type="submit" disabled=""/);
  });
});

describe('the review step', () => {
  const review = (over: Partial<Parameters<typeof ReviewChange>[0]> = {}) =>
    renderToStaticMarkup(
      <ReviewChange
        member={MEMBER}
        identity="other"
        after={['contractor_admin']}
        pending={false}
        refusal={undefined}
        onConfirm={noop}
        onBack={noop}
        {...over}
      />,
    );

  it('names the change and its consequences before anything is sent', () => {
    const markup = review();
    expect(markup).toContain('Technician to Administrator');
    expect(markup).toContain('will be able to manage the company profile');
    expect(markup).toContain('Yes, change roles');
    expect(markup).toContain('>Back<');
  });

  it('warns on the person own row', () => {
    const markup = review({
      identity: 'self',
      member: { ...MEMBER, role_keys: ['contractor_admin'] },
      after: ['technician'],
    });
    expect(markup).toContain('You will no longer be able to manage');
  });

  it('shows a refusal in an alert and disables the buttons while pending', () => {
    expect(review({ refusal: 'A company must always have at least one administrator.' })).toContain(
      'role="alert"',
    );
    expect(review({ pending: true })).toMatch(/<button type="button" disabled="">Yes, change/);
  });
});
