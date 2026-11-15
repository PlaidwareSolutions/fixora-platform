import type { Database } from '@fixora/platform-database';

import { exportRequestRepository } from '../../infrastructure/repositories/export-request-repository.js';
import {
  DATA_EXPORT_READ,
  type ExportRequestDto,
  exportRequestDto,
} from '../commands/privacy-export.js';
import { assertUserId } from './query-support.js';

/**
 * `GetPrivacyExportStatus` (FIX-ID-006 Part C): the acting user's most recent export request, or
 * `null` when there has never been one. Only the acting user's id reaches the repository (AC-08); the
 * answer never carries an object key or a link.
 */
export { DATA_EXPORT_READ };

export interface PrivacyExportStatusDto {
  readonly request: ExportRequestDto | null;
}

export async function getPrivacyExportStatus(
  database: Database,
  userId: string,
): Promise<PrivacyExportStatusDto> {
  const id = assertUserId(userId, 'GetPrivacyExportStatus');
  return database.transaction(async (tx) => {
    const latest = await exportRequestRepository.findLatest(tx, id);
    return Object.freeze({ request: latest === undefined ? null : exportRequestDto(latest) });
  });
}
