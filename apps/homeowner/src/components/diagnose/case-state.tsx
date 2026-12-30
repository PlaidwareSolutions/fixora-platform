'use client';

import type { ComponentProps } from 'react';
import Link from 'next/link';

import { ROUTES } from '../../lib/routes';
import { StateView } from '../state-view';

/**
 * A step of the diagnosis whose case cannot be read. No case, one that does not exist and one of
 * somebody else get the same words, so the page never says that a case exists.
 */
export function CaseState(
  props: ComponentProps<typeof StateView> & { readonly pageHeading: string },
) {
  const { state, pageHeading, reference } = props;
  if (state !== 'not_found' && state !== 'forbidden') return <StateView {...props} />;
  return (
    <>
      <h1>{pageHeading}</h1>
      <section className="state" data-state={state} role="alert" aria-live="polite">
        <span className="icon-chip" data-icon="spark" aria-hidden="true" />
        <h2>Start a diagnosis first</h2>
        <p>There is nothing to show here. This step opens from a problem you described.</p>
        <p className="actions">
          <Link href={ROUTES.diagnose} className="button">
            Start a diagnosis
          </Link>
          <Link href={ROUTES.services}>See your open services</Link>
        </p>
        {reference === undefined ? null : (
          <p className="help">
            Support reference: <code data-testid="support-reference">{reference}</code>.{' '}
            <Link href={ROUTES.support}>Contact support</Link>
          </p>
        )}
      </section>
    </>
  );
}
