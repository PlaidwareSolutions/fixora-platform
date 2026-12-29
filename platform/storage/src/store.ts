import type { ProviderCallContext } from '@fixora/platform-adapters';
import type { SecretValue } from '@fixora/platform-config';

/**
 * The port of private object storage (FIX-DATA-004, decisions D4 and D7; FIX-PLAT-008 conventions).
 * The owning domain authorises the caller on its metadata first; the store only signs and inspects.
 * A link is a bearer credential: it is a `SecretValue`, revealed only into the response that hands it
 * to the client, never logged.
 */
export interface SignUploadInput {
  readonly key: string;
  /** The media type the client must send; the owning domain's per purpose. */
  readonly contentType: string;
  /** The exact size the client must send, in bytes; the owning domain bounds it per purpose. */
  readonly contentLength: number;
  /** At most the configured lifetime; the configured lifetime when absent. */
  readonly expiresInSeconds?: number;
}

export interface SignReadInput {
  readonly key: string;
  readonly expiresInSeconds?: number;
  /** How a browser presents the download; `inline` when absent. */
  readonly disposition?: 'inline' | 'attachment';
}

export interface SignedUpload {
  readonly method: 'PUT';
  readonly url: SecretValue;
  /**
   * The headers the client must send unchanged: the signature covers them. `if-none-match: *` makes
   * the provider refuse to overwrite an object that already exists.
   */
  readonly headers: Readonly<Record<'content-type' | 'content-length' | 'if-none-match', string>>;
  readonly expiresAt: Date;
}

export interface SignedRead {
  readonly method: 'GET';
  readonly url: SecretValue;
  readonly expiresAt: Date;
}

export type StoredObject =
  | { readonly exists: false }
  | {
      readonly exists: true;
      readonly sizeBytes: number;
      readonly contentType: string | undefined;
      readonly etag: string | undefined;
    };

export interface ObjectStore {
  /** The bucket this store signs for: the value a metadata row records. */
  readonly bucket: string;
  signUpload(input: SignUploadInput): SignedUpload;
  signRead(input: SignReadInput): SignedRead;
  /** What is stored under a key; a `PROVIDER_*` failure when the provider cannot say. */
  inspect(key: string, context: ProviderCallContext): Promise<StoredObject>;
  /**
   * Deletes the object under a key (FIX-DIAG-008, ADR-0017 phase 3). Idempotent: an object that is
   * already absent is success. Resolves only once the provider confirmed (a 2xx or a 404); any other
   * answer, a cancellation or a failed call is a `PROVIDER_*` failure and the caller must treat the
   * object as still present. A write: an unconfirmed attempt is `PROVIDER_OUTCOME_UNKNOWN`.
   */
  delete(key: string, context: ProviderCallContext): Promise<void>;
}

/**
 * A store that can also say which objects are under a prefix (FIX-PROD-005 plan section 17): a clean-up
 * must find what an older or a newer version of the program wrote, not only the names it knows.
 */
export interface ListableObjectStore extends ObjectStore {
  /**
   * The keys under `<prefix>/`, at most the provider's one page (1,000): whoever empties a prefix asks
   * again until nothing is left. A `PROVIDER_*` failure when the provider cannot say; never an empty
   * answer in its place.
   */
  list(prefix: string, context: ProviderCallContext): Promise<readonly string[]>;
}
