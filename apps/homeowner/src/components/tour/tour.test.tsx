import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/welcome' }));

import { TourOfferView } from './tour-offer';
import { TOUR_STEPS, TourView } from './tour-page';

const none = () => undefined;
const at = (index: number) =>
  renderToStaticMarkup(<TourView index={index} onStep={none} onLeave={none} />);

describe('the short tour', () => {
  it('names each step, says how far it is and can be left on every one', () => {
    TOUR_STEPS.forEach((step, index) => {
      const html = at(index);
      expect(html).toContain(step.title);
      expect(html).toContain(`Step ${String(index + 1)} of 4`);
      expect(html).toContain('>Skip</button>');
      expect(html.includes('>Back</button>')).toBe(index > 0);
      expect(html.includes('>Next</button>')).toBe(index < 3);
    });
    expect(at(3)).toContain('Go to your home page');
    expect(at(4)).toBe('');
  });

  it('promises no choice of a technician, no phone alert and no reminder', () => {
    const words = TOUR_STEPS.map((step) => `${step.title} ${step.text}`).join(' ');
    expect(words).not.toMatch(/choose (a|your) (pro|technician)|push|phone alert|remind|review/i);
  });

  it('is offered as a card that can be refused', () => {
    const html = renderToStaticMarkup(<TourOfferView onRefuse={none} />);
    expect(html).toContain('href="/welcome"');
    expect(html).toContain('>No thanks</button>');
  });
});
