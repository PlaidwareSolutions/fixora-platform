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
  /** The first step the server holds nothing for. */
  readonly next: 'address' | 'equipment' | undefined;
}

export function passportProgress(
  twin: Pick<PropertyTwinResponse, 'property' | 'equipment'>,
): PassportProgress {
  const equipment = twin.equipment.length;
  const address = twin.property.address !== null;
  const steps = [address, equipment > 0];
  return Object.freeze({
    done: steps.filter(Boolean).length,
    steps: steps.length,
    equipment,
    next: !address ? 'address' : equipment === 0 ? 'equipment' : undefined,
  });
}

export function passportText({ done, steps, equipment, next }: PassportProgress): string {
  if (next !== undefined) {
    return `${String(done)} of ${String(steps)} saved • Add your ${next} next`;
  }
  return `${String(equipment)} equipment item${equipment === 1 ? '' : 's'} saved`;
}
