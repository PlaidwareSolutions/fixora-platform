import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { useReadSince, withNewest } from './read-since';

const ANSWER = {};
const since = (failed: boolean, running: boolean, answer: object | undefined = ANSWER) => {
  function Probe() {
    return useReadSince(answer, { failed, running });
  }
  return renderToStaticMarkup(<Probe />);
};

describe('the read that follows an answer', () => {
  it('counts as landed only when none is running and the last one did not fail', () => {
    expect(since(false, false)).toBe('landed');
    expect(since(false, true)).toBe('running');
    // the last one failed and the next one is on its way
    expect(since(true, true)).toBe('running');
    expect(since(true, false)).toBe('failed');
  });

  it('only then does the page say that it shows the newest, and a failure names the next step', () => {
    expect(withNewest('No.', 'landed', 'Check it.')).toBe(
      'No. This page now shows what Fixora has on record. Check it.',
    );
    expect(withNewest('No.', 'running', 'Check it.')).toBe('No. Reading the newest details.');
    expect(withNewest('No.', 'failed', 'Check it.')).toBe(
      'No. The newest details could not be read just now. Refresh to see what Fixora has on record.',
    );
  });
});
