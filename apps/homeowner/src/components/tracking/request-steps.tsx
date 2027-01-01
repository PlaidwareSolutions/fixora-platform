import type { RequestStep } from '../../lib/tracking/request-steps';

const STATUS: Readonly<Record<RequestStep['status'], string>> = Object.freeze({
  done: 'Done',
  now: 'Now',
  later: '',
});

/** "What happens next": the usual steps, the present one marked in words, not by its colour alone. */
export function RequestSteps({ steps }: { readonly steps: readonly RequestStep[] }) {
  if (steps.length === 0) return null;
  return (
    <section data-testid="request-steps" aria-labelledby="request-steps-heading">
      <h2 id="request-steps-heading">What happens next</h2>
      <p className="help">These are the usual steps.</p>
      <ol className="next-steps">
        {steps.map(({ key, label, status }) => (
          <li
            key={key}
            data-testid="request-step"
            data-step={key}
            data-status={status}
            aria-current={status === 'now' ? 'step' : undefined}
          >
            {label}
            {status === 'later' ? null : (
              <>
                {' '}
                <strong className="step-word">{STATUS[status]}</strong>
              </>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
