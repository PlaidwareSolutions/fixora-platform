/**
 * The request bodies of the geography commands, with exactly the contract's fields (FIX-MGMT-002 D-2):
 * `GeographyVersionRequest`, `RenameGeographyRequest`, `UpdateMarketRequest` and
 * `UpdateServiceRegionCoverageRequest`. Each command carries the version the screen read.
 */

export const versionBody = (expectedVersion: number) => ({ expected_version: expectedVersion });

export const renameBody = (expectedVersion: number, displayName: string) => ({
  expected_version: expectedVersion,
  display_name: displayName,
});

/** Only the fields that change are sent; the server refuses a body with neither. */
export function marketBody(
  expectedVersion: number,
  change: { readonly displayName?: string | undefined; readonly timeZone?: string | undefined },
) {
  return {
    expected_version: expectedVersion,
    ...(change.displayName === undefined ? {} : { display_name: change.displayName }),
    ...(change.timeZone === undefined ? {} : { time_zone: change.timeZone }),
  };
}

export const coverageBody = (expectedVersion: number, postalCodes: readonly string[]) => ({
  expected_version: expectedVersion,
  postal_codes: [...postalCodes],
});

/**
 * A display name the contract accepts: 1 to 120 characters after trimming (`RenameGeographyRequest`;
 * the server's `isDisplayName` also refuses control characters, which a text field cannot hold).
 */
export const isDisplayName = (value: string): boolean =>
  value.trim().length >= 1 && value.trim().length <= 120;

/** A time zone of the contract's length (`UpdateMarketRequest.time_zone`); the server checks IANA. */
export const isTimeZoneShape = (value: string): boolean =>
  value.trim().length >= 1 && value.trim().length <= 64;
