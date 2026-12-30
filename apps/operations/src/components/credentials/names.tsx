import type { TechnicianResponse } from '@fixora/api-client';
import { dayText } from '@fixora/staff-shell';
import Link from 'next/link';

import { shortRef } from '../review/labels';

/**
 * How a technician and a company are named on the staff screens. Fixora holds no person's name (register
 * OD-CON-004-02), so a technician is the day they started their profile, with the code behind it. The
 * day of an invitation belongs to the place it made, and whoever starts first takes the oldest open
 * place, so it is said only while nobody has the place. An API from before the days answers without.
 */
type Named = Pick<TechnicianResponse, 'status'> &
  Partial<Pick<TechnicianResponse, 'created_at' | 'profile_started_at'>>;

export const technicianTitle = ({
  status,
  created_at: made,
  profile_started_at: started,
}: Named): string => {
  if (started !== undefined && started !== null) return `Profile started ${dayText(started)}`;
  if (started === undefined || made === undefined) return 'Technician';
  if (status === 'INVITED') return `Open place, made ${dayText(made)}`;
  // any other record without a start is not one to call unused: somebody may work on it
  return status === 'INACTIVE' ? `Unused place, made ${dayText(made)}` : 'Technician';
};

export function TechnicianLink({
  id,
  technician,
}: {
  readonly id: string;
  readonly technician: Named;
}) {
  return (
    <Link href={`/ops/credentials/${id}`}>
      {technicianTitle(technician)} <span className="ref">{shortRef(id)}</span>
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
