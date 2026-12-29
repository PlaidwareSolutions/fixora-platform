/*
 * The private object storage foundation (FIX-DATA-004): the `ObjectStore` port, the metadata contract
 * the owning domains store in their own schemas, scoped keys, verification of an upload, the
 * Cloudflare R2 adapter and its `storage` configuration section. Tests use
 * `@fixora/platform-storage/testing`.
 */
export { MAX_SIGNED_URL_TTL_SECONDS, storageSection, storageSettingsFrom } from './config.js';
export type { StorageConfig, StorageSettings } from './config.js';
export { optionalStorageSection, optionalStorageSettingsFrom } from './optional-config.js';
export type { OptionalStorageConfig } from './optional-config.js';
export {
  privacyExportSection,
  privacyExportSettingsFrom,
  privacyExportWithoutStorage,
} from './privacy-export-config.js';
export type { PrivacyExportConfig, PrivacyExportRuntimeSettings } from './privacy-export-config.js';
export {
  ASSET_ID_PATTERN,
  KEY_SEGMENT_PATTERN,
  MAX_OBJECT_KEY_LENGTH,
  isObjectKey,
  objectKey,
} from './keys.js';
export {
  DATA_CLASSIFICATIONS,
  isContentType,
  isSizeBytes,
  readObjectMetadata,
} from './metadata.js';
export type { DataClassification, ObjectMetadata } from './metadata.js';
export {
  PRIVACY_EXPORT_BUNDLE,
  PRIVACY_EXPORT_PREFIX,
  type ObjectBytesStore,
  type PrivacyExportStorage,
  createPrivacyExportStorage,
  privacyExportKey,
  withObjectBytes,
} from './bytes.js';
export { createR2ObjectStore, r2EndpointOrigin } from './r2.js';
export type { R2ObjectStoreOptions } from './r2.js';
export type {
  ListableObjectStore,
  ObjectStore,
  SignReadInput,
  SignUploadInput,
  SignedRead,
  SignedUpload,
  StoredObject,
} from './store.js';
export { verifyUpload } from './verify.js';
export type { ExpectedUpload, UploadVerification } from './verify.js';
