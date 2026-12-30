import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { claim } from '../../lib/claims/fixtures';
import { CLAIM_STATUS } from './labels';
import { OpenedRecord, openedNow } from './opened-record';

const text = (now: 'new' | 'unread' | 'OPEN' | 'CLOSED'): string =>
  renderToStaticMarkup(
    <OpenedRecord
      noun="claim"
      path="/ops/claims"
      opened={openedNow('00000a01-0000', { record: claim(), now }, CLAIM_STATUS, ['CLOSED'])}
    />,
  ).replace(/<[^>]+>/g, '');

describe('what the open form says of the record it was answered with', () => {
  it('new: the way on to it', () => {
    expect(text('new')).toMatch(/^Open the new claim /);
  });
  it('opened by an earlier try: the state read now, and never a new one', () => {
    expect(text('OPEN')).toContain(
      'No new claim was opened: this request had already opened one. It is read as: Open.',
    );
    expect(text('CLOSED')).toContain(
      'It is read as: Closed. What you typed is kept, so you can confirm again',
    );
    expect(text('unread')).toContain('Its state could not be read');
    for (const now of ['OPEN', 'CLOSED', 'unread'] as const)
      expect(text(now)).not.toContain('the new claim');
  });
});
