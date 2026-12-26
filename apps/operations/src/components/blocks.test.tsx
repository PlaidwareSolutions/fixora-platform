import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Coded } from './blocks';

describe('a closed value of the server', () => {
  it('is said in words with the code beside it, and once when both are the same', () => {
    expect(renderToStaticMarkup(<Coded code="NO_ELIGIBLE_CANDIDATE" />)).toBe(
      '<span class="coded">No eligible candidate <code>NO_ELIGIBLE_CANDIDATE</code></span>',
    );
    for (const same of ['HVAC', 'outbox-dispatch']) {
      expect(renderToStaticMarkup(<Coded code={same} />)).toBe(`<code>${same}</code>`);
    }
  });
});
