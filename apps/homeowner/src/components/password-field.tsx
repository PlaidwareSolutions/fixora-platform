'use client';

import { type ComponentProps, useState } from 'react';

/** A password input whose text the person can show and hide again; hidden each time it is opened. */
export function PasswordField(props: Omit<ComponentProps<'input'>, 'type'> & { id: string }) {
  const [shown, setShown] = useState(false);
  return (
    <span className="password-field">
      <input {...props} type={shown ? 'text' : 'password'} />
      <button
        type="button"
        className="secondary"
        aria-controls={props.id}
        onClick={() => {
          setShown((value) => !value);
        }}
      >
        {shown ? 'Hide' : 'Show'}
        <span className="unseen"> password</span>
      </button>
    </span>
  );
}
