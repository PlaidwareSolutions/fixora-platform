import { dayText } from '@fixora/staff-shell';
import Link from 'next/link';

import { shortRef } from '../review/labels';

/**
 * How a technician and a company are named on the staff screens. Fixora holds no person's name (register
 * OD-CON-004-02), so a technician is the day their company added them, with the code behind it. An API
 * from before the field answers without the day.
 */
export const technicianTitle = (added: string | undefined): string =>
  added === undefined ? 'Technician' : `Technician added ${dayText(added)}`;

export function TechnicianLink({
  id,
  added,
}: {
  readonly id: string;
  readonly added: string | undefined;
}) {
  return (
    <Link href={`/ops/credentials/${id}`}>
      {technicianTitle(added)} <span className="ref">{shortRef(id)}</span>
    </Link>
  );
}

/** The company by its legal name with the code behind it, or by the code when the name is not known. */
export function CompanyLink({
  id,
  name,
}: {
  readonly id: string;
  readonly name: string | undefined;
}) {
  return (
    <Link
      href={`/ops/credentials/companies/${id}`}
      aria-label={name === undefined ? `Open company ${shortRef(id)}` : undefined}
    >
      {name === undefined ? (
        shortRef(id)
      ) : (
        <>
          {name} <span className="ref">{shortRef(id)}</span>
        </>
      )}
    </Link>
  );
}
