import type { PropertyTwinResponse } from '@fixora/api-client';

/**
 * The home passport's progress: the steps this platform can really record for a home, counted from
 * the server's own answer. The design's third step (blueprints) has no place to be kept yet, so it
 * is not counted, and no share of a step is made up.
 */
export interface PassportProgress {
  readonly done: number;
  readonly steps: number;
  readonly equipment: number;
}

export function passportProgress(
  twin: Pick<PropertyTwinResponse, 'property' | 'equipment'>,
): PassportProgress {
  const equipment = twin.equipment.length;
  const steps = [twin.property.address !== null, equipment > 0];
  return Object.freeze({
    done: steps.filter(Boolean).length,
    steps: steps.length,
    equipment,
  });
}

export function passportText({ done, steps, equipment }: PassportProgress): string {
  if (done < steps) return `${String(done)} of ${String(steps)} saved • Add your equipment next`;
  return `${String(equipment)} equipment item${equipment === 1 ? '' : 's'} saved`;
}
