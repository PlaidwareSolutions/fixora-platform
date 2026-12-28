import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { JOB_STEPS, JobSteps } from './job-steps';

const ID = '99999999-9999-4999-8999-999999999999';

describe('the steps of a job', () => {
  it.each(JOB_STEPS.map((s, i) => [s.id, i] as const))(
    '%s: says where the page stands, links every other step and not itself',
    (id, index) => {
      const html = renderToStaticMarkup(<JobSteps requestId={ID} current={id} />);
      expect(html).toContain(`Step ${String(index + 1)} of ${String(JOB_STEPS.length)}`);
      expect(html.match(/aria-current="step"/g)).toHaveLength(1);
      for (const step of JOB_STEPS) {
        const href = `href="${step.path(ID) ?? ''}"`;
        if (step.id === id) expect(html).not.toContain(href);
        else expect(html).toContain(href);
      }
      expect(html).toContain(`/jobs/${ID}/scope-change`);
    },
  );
  it('claims nothing is done: that is only ever the server\u2019s answer', () => {
    const html = renderToStaticMarkup(<JobSteps requestId={ID} current="photos" />);
    expect(html).not.toMatch(/done|complete[ds]? *</i);
  });
  it('the page of a scope change has no number', () => {
    const html = renderToStaticMarkup(<JobSteps requestId={ID} />);
    expect(html).toContain('If the work changes');
    expect(html).not.toContain('Step ');
    expect(html).not.toContain('aria-current');
  });
  it('an id that is not one draws nothing', () => {
    expect(renderToStaticMarkup(<JobSteps requestId=".." current="scope" />)).toBe('');
  });
});
