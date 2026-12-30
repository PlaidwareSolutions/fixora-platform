import type { TechnicianResponse } from '@fixora/api-client';

import { happenedOn, shortId } from '../lib/technician-status';

/**
 * What a technician is called while Fixora holds no person's name (register OD-CON-004-02): the day
 * the company added them, which its administrator remembers. The code follows, for two people added on
 * one day and for support. An API from before the field answers without the day.
 */
type Named = Pick<TechnicianResponse, 'id'> & { readonly created_at?: string };

const titleOf = ({ created_at: added }: Named): string => {
  const day = added === undefined ? '' : happenedOn(added);
  return day === '' ? 'Technician' : `Technician added ${day}`;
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
