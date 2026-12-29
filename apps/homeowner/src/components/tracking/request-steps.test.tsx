import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RequestSteps } from './request-steps';

describe('RequestSteps', () => {
  it('marks the present step in words and for assistive technology, not by colour alone', () => {
    const html = renderToStaticMarkup(
      <RequestSteps
        steps={[
          { key: 'assigned', label: 'Technician assigned', status: 'done' },
          { key: 'planned', label: 'Visit planned', status: 'now' },
          { key: 'en_route', label: 'Technician on the way', status: 'later' },
        ]}
      />,
    );
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="step"[^>]*>Visit planned <strong[^>]*>Now</);
    expect(html).toMatch(/Technician assigned <strong[^>]*>Done</);
    expect(html).toContain('Technician on the way</li>');
  });

  it('is not there without steps', () => {
    expect(renderToStaticMarkup(<RequestSteps steps={[]} />)).toBe('');
  });
});
