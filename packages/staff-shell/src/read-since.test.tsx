import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { type ScreenReads, useReadSince } from './read-since.js';

const ANSWER = {};
const since = (reads: ScreenReads | 'unsaid'): string => {
  function Probe() {
    return useReadSince(ANSWER, reads);
  }
  return renderToStaticMarkup(<Probe />);
};

describe('the read that follows an answer', () => {
  it('counts as landed only when none is running and the last one did not fail', () => {
    expect(since({ failed: false, running: false })).toBe('landed');
    expect(since({ failed: false, running: true })).toBe('running');
    expect(since({ failed: true, running: true })).toBe('running');
    expect(since({ failed: true, running: false })).toBe('failed');
    expect(since('unsaid')).toBe('unsaid');
  });
});
