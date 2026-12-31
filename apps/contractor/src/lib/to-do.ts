import type {
  ContractorAgreementResponse,
  OwnPayeeSetupResponse,
  SupplyCredentialResponse,
  SupplyServiceZonesResponse,
  TechnicianResponse,
} from '@fixora/api-client';

import { ROUTES } from './routes';
import { dateOf } from './technician-status';
import { codeWords } from './words';

/**
 * What a company can do next, for its dashboard. Pure: it repeats what the server answered to the
 * reads the company's own pages make, and points at the page where the thing is done. It decides
 * nothing: no status is advanced, no expiry is computed from a clock, no requirement is named (none is
 * published) and nothing says that a company is ready or approved.
 */

/** The answers read so far; a read that failed or is still running is absent. */
export interface ToDoFacts {
  readonly agreement?: ContractorAgreementResponse | undefined;
  readonly credentials?: readonly SupplyCredentialResponse[] | undefined;
  readonly technicians?: readonly TechnicianResponse[] | undefined;
  /** The server has more technicians than the page that was read. */
  readonly moreTechnicians?: boolean | undefined;
  readonly zones?: SupplyServiceZonesResponse['zones'] | undefined;
  /** What the server offers the company to do about its payment setup; `null`: nothing. */
  readonly paymentStep?: OwnPayeeSetupResponse['next_step'] | undefined;
}

export interface ToDo {
  readonly key: string;
  readonly href: string;
  readonly icon: string;
  readonly title: string;
  readonly note: string;
}

type Credential = SupplyCredentialResponse;

/** The statuses that need the company, with their words; a renewal is a new record beside the old one. */
const NEEDS_YOU: Readonly<Partial<Record<Credential['status'], (c: Credential) => string>>> =
  Object.freeze({
    REJECTED: () => 'Fixora did not accept it. Check it in the list and add a new one.',
    EXPIRED: () => 'It has expired. Add the new one.',
    EXPIRING: (c: Credential) =>
      c.expires_at === null
        ? 'It expires soon. Add the new one.'
        : `It expires ${dateOf(c.expires_at)}. Add the new one.`,
  });

/** The statuses of a record that already takes the place of an older one. */
const REPLACES: ReadonlySet<string> = new Set(['SUBMITTED', 'VERIFYING', 'VERIFIED']);

function credentialToDos(credentials: readonly Credential[]): readonly ToDo[] {
  const nameOf = ({ kind, credential_code: code }: Credential): string => `${kind}:${code}`;
  // the server lists them by the time they were sent, so the last of a name is the newest
  const newest = new Map(
    credentials.filter((c) => NEEDS_YOU[c.status] !== undefined).map((c) => [nameOf(c), c]),
  );
  return credentials.flatMap((credential) => {
    const words = NEEDS_YOU[credential.status];
    const name = nameOf(credential);
    const replaced = credentials.some(
      (other) =>
        other.kind === credential.kind &&
        other.credential_code === credential.credential_code &&
        REPLACES.has(other.status),
    );
    if (words === undefined || replaced || newest.get(name) !== credential) return [];
    const insurance = credential.kind === 'INSURANCE';
    return [
      {
        key: name,
        href: insurance ? ROUTES.insurance : ROUTES.credentials,
        icon: insurance ? 'shield' : 'badge',
        title: codeWords(credential.credential_code),
        note: words(credential),
      },
    ];
  });
}

/** Where the technician or the company does the next step; Fixora does the others. */
const COMPANY_STEP: ReadonlySet<string> = new Set([
  'INVITED',
  'PROFILE_STARTED',
  'DOCUMENTS_PENDING',
]);
const STOPPED: ReadonlySet<string> = new Set(['REJECTED', 'SUSPENDED']);

export function toDosOf(facts: ToDoFacts): readonly ToDo[] {
  const list: ToDo[] = [];
  const add = (key: string, href: string, icon: string, title: string, note: string): void => {
    list.push({ key, href, icon, title, note });
  };
  const { agreement, credentials, paymentStep, technicians, zones } = facts;
  if (agreement?.status === 'PENDING') {
    add(
      'agreement',
      ROUTES.profile,
      'building',
      'Your agreement with Fixora',
      'It is waiting for your answer on the company profile.',
    );
  }
  if (credentials !== undefined) {
    list.push(...credentialToDos(credentials));
    if (!credentials.some((c) => c.kind !== 'INSURANCE')) {
      add('credentials', ROUTES.credentials, 'badge', 'Add a credential', 'None is on file yet.');
    }
    if (!credentials.some((c) => c.kind === 'INSURANCE')) {
      add('insurance', ROUTES.insurance, 'shield', 'Add your insurance', 'None is on file yet.');
    }
  }
  if (zones?.length === 0) {
    add(
      'zones',
      ROUTES.serviceZones,
      'pin',
      'Choose your service areas',
      'You have not chosen any yet.',
    );
  }
  // only where the company itself has something to do: Fixora does the other steps (FIX-CON-013)
  if (paymentStep === 'START' || paymentStep === 'ADDRESS') {
    add(
      'payment-setup',
      ROUTES.payouts,
      'wallet',
      paymentStep === 'START' ? 'Set up how your company is paid' : 'Check your payment setup',
      'Your company can be paid only when it is finished. (Placeholder)',
    );
  }
  if (technicians?.length === 0) {
    add(
      'invite',
      ROUTES.technicianInvite,
      'team',
      'Invite your first technician',
      'You have none yet. Create a link and send it to them.',
    );
  }
  const some = (statuses: ReadonlySet<string>): boolean =>
    technicians?.some((t) => statuses.has(t.status)) === true;
  const waiting = some(COMPANY_STEP);
  const stopped = some(STOPPED);
  if (waiting) {
    add(
      'technicians',
      ROUTES.technicians,
      'team',
      'Finish setting up your technicians',
      'Not all of them are ready. Open one to see what is still needed.',
    );
  }
  if (stopped) {
    add(
      'technicians-stopped',
      ROUTES.technicians,
      'team',
      'A technician cannot take jobs',
      'A profile was not approved, or is suspended. Open it to see what that means.',
    );
  }
  if (!waiting && !stopped && technicians !== undefined && facts.moreTechnicians === true) {
    // the rest of the list was not read, so nothing may be said about it
    add(
      'technicians',
      ROUTES.technicians,
      'team',
      'Check your technicians',
      'Only the first ones were checked here. Open the list to see everyone.',
    );
  }
  return Object.freeze(list);
}
