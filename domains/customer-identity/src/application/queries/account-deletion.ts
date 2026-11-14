import type { Database } from '@fixora/platform-database';

import {
  ACCOUNT_DELETION_READ,
  type DeletionRequestDto,
  deletionRequestDto,
} from '../commands/account-deletion-request.js';
import { deletionRequestRepository } from '../../infrastructure/repositories/deletion-request-repository.js';
import { assertUserId } from './query-support.js';

/**
 * `GetAccountDeletionStatus` (FIX-ID-006 Part A, proposed amendment A-5): the state of the acting
 * user's own most recent deletion request, or `null` when there has never been one. Only the acting
 * user's id reaches the repository, so no request of another user can be read (AC-08). A request held
 * by Trust & Risk is reported as due, with no sign of a hold (`deletionRequestDto`).
 */
export { ACCOUNT_DELETION_READ };

export interface AccountDeletionStatusDto {
  readonly request: DeletionRequestDto | null;
}

export async function getAccountDeletionStatus(
  database: Database,
  userId: string,
): Promise<AccountDeletionStatusDto> {
  const id = assertUserId(userId, 'GetAccountDeletionStatus');
  return database.transaction(async (tx) => {
    const latest = await deletionRequestRepository.findLatest(tx, id);
    return Object.freeze({ request: latest === undefined ? null : deletionRequestDto(latest) });
  });
}
