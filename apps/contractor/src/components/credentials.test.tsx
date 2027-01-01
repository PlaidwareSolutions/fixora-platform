import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { AddCredentialForm, CredentialRows, UploadStatus } from './credentials';

const base = {
  id: '11111111-1111-4111-8111-111111111111',
  contractor_id: '22222222-2222-4222-8222-222222222222',
  technician_id: null,
  kind: 'LICENSE',
  credential_code: 'FIXTURE_LICENCE',
  status: 'SUBMITTED',
  expires_at: '2031-02-03T00:00:00.000Z',
  decision_reason_code: null,
  version: 1,
} as const;

describe('the credential views (FIX-CON-005)', () => {
  it('shows a submitted credential as submitted, with no approval and no decision control', () => {
    const markup = renderToStaticMarkup(<CredentialRows credentials={[base]} />);
    expect(markup).toContain('data-status="SUBMITTED"');
    expect(markup).toContain('Waiting for review');
    expect(markup).toContain('expires Feb 3, 2031');
    expect(markup).not.toMatch(/Verified|approve/i);
    expect(markup).not.toContain('<button');
  });

  it('shows a rejected credential with its reason code only (AC-02)', () => {
    const markup = renderToStaticMarkup(
      <CredentialRows
        credentials={[{ ...base, status: 'REJECTED', decision_reason_code: 'DOCUMENT_UNREADABLE' }]}
      />,
    );
    expect(markup).toContain('Not accepted');
    expect(markup).toContain('data-testid="rejection-code"');
    expect(markup).toContain('data-code="DOCUMENT_UNREADABLE">Reason: Document unreadable</span>');
  });

  it('does not show a reason code on a credential that is not rejected', () => {
    const markup = renderToStaticMarkup(
      <CredentialRows
        credentials={[{ ...base, status: 'VERIFYING', decision_reason_code: 'STALE_CODE' }]}
      />,
    );
    expect(markup).not.toContain('STALE_CODE');
    expect(markup).not.toContain('rejection-code');
  });

  it('offers the upload control only on submitted and verifying rows (the server accepts no other)', () => {
    const slots = (status: string): number =>
      renderToStaticMarkup(
        <CredentialRows
          credentials={[{ ...base, status: status as never }]}
          renderUpload={() => <i data-testid="slot" />}
        />,
      ).split('data-testid="slot"').length - 1;
    expect(slots('SUBMITTED')).toBe(1);
    expect(slots('VERIFYING')).toBe(1);
    for (const status of ['REJECTED', 'VERIFIED', 'EXPIRING', 'EXPIRED']) {
      expect(slots(status), status).toBe(0);
    }
  });

  it('shows an unknown future status as unknown, never raw', () => {
    const markup = renderToStaticMarkup(
      <CredentialRows credentials={[{ ...base, status: 'NEW_VALUE' as never }]} />,
    );
    expect(markup).toContain('Unknown status');
    expect(markup).not.toMatch(/>NEW_VALUE</);
  });

  it('adds the upload control per row only where the screen offers one', () => {
    const markup = renderToStaticMarkup(
      <CredentialRows credentials={[base]} renderUpload={() => <i data-testid="slot" />} />,
    );
    expect(markup).toContain('data-testid="slot"');
    expect(renderToStaticMarkup(<CredentialRows credentials={[base]} />)).not.toContain('slot');
  });

  it('lists an insurance row read-only here, with a link to /insurance and no upload control (FIX-CON-006 review)', () => {
    const markup = renderToStaticMarkup(
      <CredentialRows
        credentials={[{ ...base, kind: 'INSURANCE' }]}
        renderUpload={() => <i data-testid="slot" />}
      />,
    );
    expect(markup).toContain('data-testid="credential-row"');
    expect(markup).toContain('href="/insurance"');
    expect(markup).not.toContain('slot');
  });

  it('says the document was received, not reviewed, and never approved (AC-01)', () => {
    const markup = renderToStaticMarkup(<UploadStatus state={{ phase: 'received' }} />);
    expect(markup).toContain('Document received. It has not been reviewed.');
    expect(markup).not.toMatch(/approved|verified/i);
  });

  it('answers "not available yet" calmly when the limits are not set, as a status and not an error page', () => {
    const markup = renderToStaticMarkup(
      <UploadStatus state={{ phase: 'problem', problem: 'not_available' }} />,
    );
    expect(markup).toContain('Document upload is not available yet');
    expect(markup).toContain('data-problem="not_available"');
  });

  it('says an upload without a clear answer is not confirmed, never failed, and offers the same upload again', () => {
    const attempt = {
      file: new Blob(['x']),
      request: { idempotencyKey: 'a', correlationId: 'b' },
      confirm: { idempotencyKey: 'c', correlationId: 'd' },
    };
    const markup = renderToStaticMarkup(
      <UploadStatus
        state={{ phase: 'unconfirmed', reference: 'ref-1', attempt }}
        onRetry={() => undefined}
      />,
    );
    expect(markup).toContain('We could not confirm whether Fixora received this document.');
    expect(markup).toContain('try again with the same document');
    expect(markup).toContain('Try again');
    expect(markup).toContain('ref-1');
    expect(markup).not.toMatch(/refused|failed|went wrong/i);
  });

  it('asks for the license detail for a license, names no credential and lists no required code', () => {
    const markup = renderToStaticMarkup(
      <AddCredentialForm pending={false} onSubmit={() => undefined} />,
    );
    expect(markup).toContain('License number');
    expect(markup).toContain('Issued by');
    expect(markup).toContain('The list of required credentials has not been published yet');
    // FIX-CON-005 D-5: no code is suggested
    expect(markup).not.toMatch(/<datalist| list=/);
    expect(markup).not.toContain('<option value="INSURANCE"');
    expect(markup).toContain('A renewal is a new credential');
  });

  it('a renewal repeats the kind and the code of its own record, as words, and asks for neither', () => {
    const markup = renderToStaticMarkup(
      <AddCredentialForm
        pending={false}
        renewal={{ kind: 'LICENSE', code: 'TRADE_LICENSE' }}
        onSubmit={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(markup).toContain('<h2>Renew Trade license</h2>');
    expect(markup).not.toMatch(/name="(code|kind)"/);
    expect(markup).toContain('The list of required credentials has not been published yet');
    expect(markup).toContain('Cancel');
  });

  it('offers a renewal of a license or another credential, not of insurance or an unknown kind', () => {
    const offered = (kind: string) =>
      renderToStaticMarkup(
        <CredentialRows
          credentials={[{ ...base, kind: kind as typeof base.kind }]}
          onRenew={() => undefined}
        />,
      ).includes('>Renew<');
    expect(['LICENSE', 'OTHER', 'INSURANCE', 'LATER_KIND'].map(offered)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
