/**
 * What a consent is recorded with (`policy_or_terms_version`): the wording set the person read and
 * its version, as one identifier. The server keeps at most 64 characters and refuses a longer one,
 * so a consent is never recorded with a shortened, ambiguous version.
 */
export const wordingVersion = (set: {
  readonly wording_set_id: string;
  readonly version: number;
}): string => `${set.wording_set_id}/${String(set.version)}`;
