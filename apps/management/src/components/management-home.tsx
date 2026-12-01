'use client';

import Link from 'next/link';

import { GEOGRAPHY_READ_PERMISSION, holds } from '../lib/access';
import { useShell } from '../lib/shell-context';

/**
 * The Management home (FIX-MGMT-001; FIX-MGMT-002 D-1): a link to each screen the server's list
 * allows. Presentation only (ADR-0012 R19). The text is a placeholder marked not for release.
 */
export function ManagementHome() {
  const { permissions } = useShell();
  const markets = holds(permissions, GEOGRAPHY_READ_PERMISSION);
  return (
    <>
      <h1>Management</h1>
      {markets ? (
        <ul>
          <li>
            <Link href="/manage/markets">Markets, service regions and communities</Link>
          </li>
        </ul>
      ) : (
        <p>No management screens are available yet. (Placeholder text, not for release.)</p>
      )}
    </>
  );
}
