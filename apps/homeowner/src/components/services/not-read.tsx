import { useId } from 'react';
import { TryAgain } from '../try-again';
/** A part of the services was refused or unreadable: said, so that nothing missing reads as nothing open. */
export function ServicesNotRead({ onRetry }: { readonly onRetry?: (() => void) | undefined }) {
  const about = useId();
  return (
    <p role="status" className="part-failed" data-testid="services-not-read">
      <span id={about}>
        Some of your services could not be read in full, so something may be missing here.
      </span>{' '}
      {onRetry === undefined ? null : <TryAgain inRegion onRetry={onRetry} about={about} />}
    </p>
  );
}
