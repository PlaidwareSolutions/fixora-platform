import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { InsuranceRows, RecordInsuranceForm } from './insurance';

const base = {
  id: '11111111-1111-4111-8111-111111111111',
  contractor_id: '22222222-2222-4222-8222-222222222222',
  technician_id: null,
  kind: 'INSURANCE',
  credential_code: 'FIXTURE_POLICY',
  status: 'SUBMITTED',
  expires_at: '2031-02-03T00:00:00.000Z',
  decision_reason_code: null,
  version: 1,
} as const;

describe('the insurance views (FIX-CON-006)', () => {
  it('shows the status and the expiry exactly as the server sent them (AC-01)', () => {
    const markup = renderToStaticMarkup(<InsuranceRows records={[base]} />);
    expect(markup).toContain('data-status="SUBMITTED"');
    expect(markup).toContain('expires Feb 3, 2031');
    expect(markup).not.toMatch(/Verified|approve|<button/i);
  });

  it('computes no expiry state: an expired date on a submitted record stays submitted', () => {
    const markup = renderToStaticMarkup(
      <InsuranceRows records={[{ ...base, expires_at: '2001-01-01T00:00:00.000Z' }]} />,
    );
    expect(markup).toContain('data-status="SUBMITTED"');
    expect(markup).not.toMatch(/expired/i);
  });

  it('says so when no expiry date is recorded, and when nothing is on file', () => {
    expect(
      renderToStaticMarkup(<InsuranceRows records={[{ ...base, expires_at: null }]} />),
    ).toContain('No expiry date recorded');
    expect(renderToStaticMarkup(<InsuranceRows records={[]} />)).toContain(
      'No insurance recorded.',
    );
  });

  it('shows a rejected record with its reason code only, and no code on any other status', () => {
    const rejected = renderToStaticMarkup(
      <InsuranceRows
        records={[{ ...base, status: 'REJECTED', decision_reason_code: 'DOCUMENT_UNREADABLE' }]}
      />,
    );
    expect(rejected).toContain(
      'data-code="DOCUMENT_UNREADABLE">Reason: Document unreadable</span>',
    );
    const stale = renderToStaticMarkup(
      <InsuranceRows records={[{ ...base, status: 'VERIFYING', decision_reason_code: 'STALE' }]} />,
    );
    expect(stale).not.toContain('STALE');
  });

  it('adds the upload control per row only where the screen offers one', () => {
    expect(
      renderToStaticMarkup(
        <InsuranceRows records={[base]} renderUpload={() => <i data-testid="slot" />} />,
      ),
    ).toContain('data-testid="slot"');
    expect(renderToStaticMarkup(<InsuranceRows records={[base]} />)).not.toContain('slot');
  });

  it('offers the upload for a SUBMITTED insurance row here, though /credentials does not', () => {
    const markup = renderToStaticMarkup(
      <InsuranceRows records={[base]} renderUpload={() => <i data-testid="slot" />} />,
    );
    expect(markup).toContain('slot');
  });

  it('offers the upload only for a record still under review', () => {
    const slot = () => <i data-testid="slot" />;
    for (const status of ['SUBMITTED', 'VERIFYING'] as const) {
      expect(
        renderToStaticMarkup(<InsuranceRows records={[{ ...base, status }]} renderUpload={slot} />),
      ).toContain('slot');
    }
    for (const status of ['VERIFIED', 'REJECTED', 'EXPIRING', 'EXPIRED'] as const) {
      expect(
        renderToStaticMarkup(<InsuranceRows records={[{ ...base, status }]} renderUpload={slot} />),
      ).not.toContain('slot');
    }
  });

  it('asks for carrier, policy number and dates; lists no required code or coverage', () => {
    const markup = renderToStaticMarkup(
      <RecordInsuranceForm pending={false} onSubmit={() => undefined} />,
    );
    expect(markup).toContain('Insurance company');
    expect(markup).toContain('Policy number');
    expect(markup).toContain('Policy starts on');
    expect(markup).toContain('The list of required credentials has not been published yet');
    // FIX-CON-005 D-5: no code is suggested
    expect(markup).not.toMatch(/<datalist| list=/);
    expect(markup).not.toMatch(/minimum|coverage|limit/i);
  });

  it('a renewal repeats the code of its own record, as words, and does not ask for it', () => {
    const markup = renderToStaticMarkup(
      <RecordInsuranceForm
        pending={false}
        renewalCode="GENERAL_LIABILITY"
        onSubmit={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(markup).toContain('<h2>Renew General liability insurance</h2>');
    expect(markup).not.toContain('name="code"');
    expect(markup).toContain('Cancel');
  });
});
