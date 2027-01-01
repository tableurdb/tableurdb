import { DiskStore } from "./disk.js";
import { S3Store } from "./s3.js";
import { credentialsOf, type FileSettings, STORE_NEEDS } from "./settings.js";
import type { FileStore } from "./store.js";

export { DiskStore } from "./disk.js";
export type { FileSettings } from "./settings.js";
export * from "./store.js";
export { storeTrouble, type StoreTrouble } from "./trouble.js";

export function createFileStore(
  settings: FileSettings,
  hooks: { onUnavailable?: () => void } = {},
): FileStore {
  if (settings.STORAGE_DRIVER === "disk") {
    return new DiskStore(settings.STORAGE_PATH);
  }
  const credentials = credentialsOf(settings);
  if (!settings.S3_ENDPOINT || !credentials || !settings.S3_BUCKET) {
    throw new Error(STORE_NEEDS);
  }
  return new S3Store({
    endpoint: settings.S3_ENDPOINT,
    region: settings.S3_REGION || "us-east-1",
    credentials,
    bucket: settings.S3_BUCKET,
    serverSideEncryption: settings.S3_SERVER_SIDE_ENCRYPTION,
    kmsKeyId: settings.S3_KMS_KEY_ID,
    tlsCa: settings.S3_TLS_CA,
    onUnavailable: hooks.onUnavailable,
  });
}
