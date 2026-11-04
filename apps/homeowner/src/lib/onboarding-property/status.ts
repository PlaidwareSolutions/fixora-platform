/** A human word for the property status the server returns (never a status the client decides). */
export function statusLabel(status: string): string {
  switch (status) {
    case 'DRAFT':
      return 'Saved as a draft';
    case 'ACTIVE':
      return 'Active';
    case 'ARCHIVED':
      return 'Archived';
    default:
      return 'Other';
  }
}
