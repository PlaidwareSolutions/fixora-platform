import type { TechnicianResponse } from '@fixora/api-client';

import { happenedOn, shortId } from '../lib/technician-status';

/**
 * What a technician is called while Fixora holds no person's name (register OD-CON-004-02): the day
 * they started their profile, with the code for telling two of one day apart. Never the day of an
 * invitation: it belongs to the place the invitation made, and whoever starts first takes the oldest
 * open place. That day is said only of a place, while nobody has it. An API from before the days
 * answers without them.
 */
type Named = Pick<TechnicianResponse, 'id' | 'status'> &
  Partial<Pick<TechnicianResponse, 'created_at' | 'profile_started_at'>>;

const titleOf = ({ status, created_at: made, profile_started_at: started }: Named): string => {
  if (started !== undefined && started !== null) return `Profile started ${happenedOn(started)}`;
  if (started === undefined || made === undefined) return 'Technician';
  if (status === 'INVITED') return `Open place, made ${happenedOn(made)}`;
  // any other record without a start is not one to call unused: somebody may work on it
  return status === 'INACTIVE' ? `Unused place, made ${happenedOn(made)}` : 'Technician';
};

/** In one line of plain text: a choice of a list, a label. */
export const technicianText = (technician: Named): string =>
  `${titleOf(technician)}, ${shortId(technician.id)}`;

export function TechnicianName({ technician }: { readonly technician: Named }) {
  return (
    <>
      {titleOf(technician)} <span className="ref">{shortId(technician.id)}</span>
    </>
  );
}

/** Beside every place where one technician is chosen or looked at: how to be sure who it is. */
export function TechnicianCodeNote() {
  return (
    <p className="help" data-testid="technician-code-note">
      Names are not shown yet. Before you change something for a person, ask them for their code:
      each technician sees it on their profile, under Reference for support. It is a different code
      from the one under Team and roles.
    </p>
  );
}
