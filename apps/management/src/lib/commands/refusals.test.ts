import { describe, expect, it } from 'vitest';

import { BASE_REFUSAL_COPY, type BaseRefusalId, readRefusalCopy } from './refusals';

describe('a page that could not be read', () => {
  it('does not speak of something sent, which only a command can leave open', () => {
    for (const id of ['unavailable', 'timeout', 'unconfirmed'] as const) {
      const said = readRefusalCopy(id, BASE_REFUSAL_COPY[id]);
      expect(said.title).toBe(BASE_REFUSAL_COPY[id].title);
      expect(said.body).toContain('Try again');
      expect(said.body).not.toContain('sending');
    }
  });

  it('leaves every other refusal, and the words of a screen of its own, as they are', () => {
    for (const id of Object.keys(BASE_REFUSAL_COPY) as BaseRefusalId[]) {
      if (['unavailable', 'timeout', 'unconfirmed'].includes(id)) continue;
      expect(readRefusalCopy(id, BASE_REFUSAL_COPY[id])).toBe(BASE_REFUSAL_COPY[id]);
    }
    const own = { title: 'The trades could not be read again', body: 'May be out of date.' };
    expect(readRefusalCopy('unconfirmed', own)).toBe(own);
  });
});
