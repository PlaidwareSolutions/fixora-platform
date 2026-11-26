import { describe, expect, it } from 'vitest';

import { createReadGate } from './read-gate';

describe('review M3: only the latest read may apply', () => {
  it('two reads in flight: the older one landing last is dropped, the newer state stays', () => {
    const gate = createReadGate();
    let shown = 'nothing';
    const older = gate.begin();
    const newer = gate.begin();
    // the newer read lands first and applies
    if (gate.isLatest(newer)) shown = 'newer';
    // the older read lands last: it must not overwrite
    if (gate.isLatest(older)) shown = 'older';
    expect(shown).toBe('newer');
  });

  it('once the screen is gone no read applies; a new read opens it again', () => {
    const gate = createReadGate();
    const token = gate.begin();
    gate.close();
    expect(gate.isLatest(token)).toBe(false);
    expect(gate.isLatest(gate.begin())).toBe(true);
  });
});
