'use client';

import { type ReactNode, useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import {
  type SetupAddress,
  type SetupAnswer,
  setupAddressOf,
} from '../../lib/payments/setup-address';
import { takeFocus } from '../../lib/use-confirm-focus';
import { shortRef, when } from '../review/labels';

/**
 * A company's one-time setup address (FIX-OPSW-008 L-6; ADR-0019 PC-8), as the invitation's link. It
 * lives in this hook's state only, is shown once as text to copy, and goes when the person puts it away,
 * leaves the page, signs out here or in another tab, or the session ends. It is never an anchor, so
 * nobody opens it by mistake and the browser keeps no record of it; no report, log or storage gets it.
 */

const LOST =
  'No setup address came with the answer, and the company needs one to finish. Make a new one on the company’s page.';
/** After a start: the account is made, and the same section offers a new address. */
const STARTED_WITHOUT =
  'The company has its account now, but no usable setup address came with the answer. Make a new one here.';
const NONE_USABLE = 'No usable setup address came with the answer. Ask for another one.';

function AddressPanel({
  setup,
  onDone,
}: {
  readonly setup: SetupAddress;
  readonly onDone: () => void;
}) {
  const [copy, setCopy] = useState<'copied' | 'failed' | undefined>(undefined);
  const { address, companyId, validUntil } = setup;
  const field = `setup-address-${companyId}`;
  return (
    <section
      className="notice-box"
      aria-labelledby={`${field}-title`}
      data-testid="setup-address-panel"
    >
      <h2 id={`${field}-title`}>The setup address of company {shortRef(companyId)}</h2>
      <p role="alert">
        This address is shown <strong>only once</strong> and works until {when(validUntil)}. Copy it
        now and hand it directly to the person who sets the company up. Do not open it yourself, and
        keep it out of chats, tickets and notes: whoever has it can enter the company’s details at
        the provider. It goes when you leave this page, sign out, or are asked to sign in again.
      </p>
      <label htmlFor={field}>Setup address</label>
      <input
        id={field}
        readOnly
        autoComplete="off"
        value={address}
        data-testid="setup-address"
        onFocus={(event) => {
          event.currentTarget.select();
        }}
      />
      <p>
        <button
          type="button"
          onClick={() => {
            setCopy(undefined);
            navigator.clipboard.writeText(address).then(
              () => {
                setCopy('copied');
              },
              () => {
                setCopy('failed');
              },
            );
          }}
        >
          Copy the address
        </button>{' '}
        <button type="button" className="secondary" onClick={onDone}>
          Done, I have the address
        </button>
      </p>
      {copy === undefined ? null : (
        <p role="status">
          {copy === 'copied'
            ? 'Copied.'
            : 'Copying was not possible here: select the address and copy it.'}
        </p>
      )}
    </section>
  );
}

export function useSetupAddresses(): {
  /** Takes the address out of an answer, and says whether there is one. */
  readonly take: (answer: SetupAnswer) => string;
  readonly panels: ReactNode;
} {
  const { session } = useServices();
  /** One for each company: a second answer never takes the first address off the page. */
  const [shown, setShown] = useState<readonly SetupAddress[]>([]);
  /** The company whose address the person put away last. */
  const [away, setAway] = useState<string | undefined>(undefined);

  useEffect(() => {
    const putAway = (): void => {
      setShown([]);
    };
    // sign-out here, the other tabs' signal (which ends the session state) and any expiry
    const unsubscribe = session.subscribe((state) => {
      if (state.status !== 'signed_in') putAway();
    });
    // a page the browser keeps for "back" keeps its memory too
    window.addEventListener('pagehide', putAway);
    return () => {
      unsubscribe();
      window.removeEventListener('pagehide', putAway);
    };
  }, [session]);

  return {
    take: (answer) => {
      const setup = setupAddressOf(answer, session.getState().status === 'signed_in');
      if (setup === undefined) {
        if ('result' in answer) return LOST;
        return 'provider' in answer ? STARTED_WITHOUT : NONE_USABLE;
      }
      setAway(undefined);
      setShown((all) => [...all.filter((s) => s.companyId !== setup.companyId), setup]);
      return 'A setup address came with the answer. It is shown once, on this page.';
    },
    panels: (
      <>
        {away === undefined ? null : (
          <p
            key={`away:${away}`}
            role="status"
            tabIndex={-1}
            ref={takeFocus}
            data-testid="setup-address-away"
          >
            The setup address of company {shortRef(away)} is no longer shown. If it was not handed
            over, make a new one on the company’s page.
          </p>
        )}
        {shown.map((setup) => (
          <AddressPanel
            key={setup.companyId}
            setup={setup}
            onDone={() => {
              setShown((all) => all.filter((s) => s !== setup));
              setAway(setup.companyId);
            }}
          />
        ))}
      </>
    ),
  };
}
