'use client';

import { type ReactNode, useState } from 'react';

/**
 * Copies one value that is already shown beside it, such as a reference another form asks for. The
 * value goes nowhere but the clipboard, on a click only; where the browser refuses, the person is told
 * to select the text. `name` says what is copied ("credential reference").
 */
export function CopyButton({
  text,
  name,
}: {
  readonly text: string;
  readonly name: string;
}): ReactNode {
  const [outcome, setOutcome] = useState<'copied' | 'failed' | undefined>(undefined);
  return (
    <>
      <button
        type="button"
        className="secondary"
        onClick={() => {
          setOutcome(undefined);
          // absent where the page is not served securely: said like any other refusal
          const written = (navigator.clipboard as Clipboard | undefined)?.writeText(text);
          (written ?? Promise.reject(new Error('no clipboard'))).then(
            () => {
              setOutcome('copied');
            },
            () => {
              setOutcome('failed');
            },
          );
        }}
      >
        Copy the {name}
      </button>{' '}
      <span role="status">
        {outcome === undefined
          ? null
          : outcome === 'copied'
            ? 'Copied.'
            : `Copying was not possible here: select the ${name} and copy it.`}
      </span>
    </>
  );
}
