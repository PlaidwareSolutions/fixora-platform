/** A part of the services was refused or unreadable: said, so that nothing missing reads as nothing open. */
export function ServicesNotRead({ onRetry }: { readonly onRetry?: (() => void) | undefined }) {
  return (
    <p role="status" className="part-failed" data-testid="services-not-read">
      Some of your services could not be read in full, so something may be missing here.{' '}
      {onRetry === undefined ? null : (
        <button type="button" className="secondary" onClick={onRetry}>
          Try again
        </button>
      )}
    </p>
  );
}
