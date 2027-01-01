import type { ReconciliationItem } from '../../domain/aggregates/model.js';

/** Whether this person closed the item, or stated what a colleague closed it with: both judged the doubt. */
export const hasJudged = (
  item: Pick<ReconciliationItem, 'resolvedByUserId' | 'statedByUserId'>,
  userId: string,
): boolean => item.resolvedByUserId === userId || item.statedByUserId === userId;
