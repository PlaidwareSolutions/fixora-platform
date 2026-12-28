import Link from 'next/link';

import { useJobStepsHeld } from '../lib/job-steps-hold';
import {
  briefPath,
  completePath,
  evidencePath,
  findingsPath,
  partsPath,
  scopeChangePath,
  scopePath,
  tasksPath,
} from '../lib/routes';

/**
 * The pages of one job in the order the work goes, so that they read as one job and not as eight
 * pages. It says where this page stands and nothing about what is finished: only Fixora's own answer
 * on each page can say that. The change of scope has no number, because most jobs have none.
 */
export const JOB_STEPS = Object.freeze([
  { id: 'brief', name: 'Brief', about: 'What the homeowner described.', path: briefPath },
  { id: 'findings', name: 'Findings', about: 'What you see on site.', path: findingsPath },
  { id: 'scope', name: 'Scope', about: 'Agree the work, then start it.', path: scopePath },
  { id: 'photos', name: 'Photos', about: 'Before the work and after it.', path: evidencePath },
  { id: 'tasks', name: 'Tasks', about: 'What you did.', path: tasksPath },
  { id: 'parts', name: 'Parts', about: 'What you installed.', path: partsPath },
  { id: 'finish', name: 'Finish', about: 'Send the completed work to Fixora.', path: completePath },
] as const);

export type JobStep = (typeof JOB_STEPS)[number]['id'];

export function JobSteps({
  requestId,
  current,
}: {
  readonly requestId: string;
  /** This page's step; none on the page of a scope change. */
  readonly current?: JobStep;
}) {
  const held = useJobStepsHeld();
  if (briefPath(requestId) === undefined) return null;
  const at = JOB_STEPS.findIndex((step) => step.id === current);
  const change = scopeChangePath(requestId);
  return (
    <details className="job-steps" data-testid="job-steps">
      <summary>
        <span className="job-steps-now">
          {at < 0 ? (
            'If the work changes'
          ) : (
            <>
              Step {at + 1} of {JOB_STEPS.length}: <strong>{JOB_STEPS[at]?.name}</strong>
            </>
          )}
        </span>{' '}
        <span className="job-steps-all">All steps</span>
        <span className="job-steps-bar" aria-hidden="true">
          {JOB_STEPS.map((step, index) => (
            <span key={step.id} data-now={index === at ? 'true' : undefined} />
          ))}
        </span>
      </summary>
      <nav aria-label="Steps of this job">
        {held ? (
          <div className="job-steps-held" data-testid="job-steps-held">
            These pages cannot be opened from here right now.
          </div>
        ) : null}
        <ol>
          {JOB_STEPS.map((step, index) => (
            <li key={step.id}>
              {index === at ? (
                <span aria-current="step">{step.name}</span>
              ) : held ? (
                <span data-held="true">{step.name}</span>
              ) : (
                <Link href={step.path(requestId) ?? ''}>{step.name}</Link>
              )}
              <span className="job-steps-about">{step.about}</span>
            </li>
          ))}
        </ol>
        {change === undefined || at < 0 ? null : (
          <p>
            {held ? (
              <span data-held="true">The work changed</span>
            ) : (
              <Link href={change}>The work changed</Link>
            )}
            <span className="job-steps-about">Ask the homeowner to approve a change.</span>
          </p>
        )}
      </nav>
    </details>
  );
}
