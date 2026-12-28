import { DiskStore } from "./disk.js";
import { type S3Config, S3Store } from "./s3.js";
import type { FileStore } from "./store.js";

export { DiskStore } from "./disk.js";
export * from "./store.js";
export { storeTrouble, type StoreTrouble } from "./trouble.js";

export type FileSettings = {
  STORAGE_DRIVER: "disk" | "s3";
  STORAGE_PATH: string;
  S3_ENDPOINT?: string;
  S3_REGION?: string;
  S3_ACCESS_KEY?: string;
  S3_SECRET_KEY?: string;
  /** What opens the store: the two keys above, or the machine's role. */
  S3_CREDENTIALS: "keys" | "machine";
  S3_BUCKET?: string;
  S3_SERVER_SIDE_ENCRYPTION?: "AES256" | "aws:kms";
  S3_KMS_KEY_ID?: string;
  /** PEM CA of the store (from `S3_CA_FILE`). */
  S3_TLS_CA?: string;
};

export function createFileStore(
  settings: FileSettings,
  hooks: { onUnavailable?: () => void } = {},
): FileStore {
  if (settings.STORAGE_DRIVER === "disk") {
    return new DiskStore(settings.STORAGE_PATH);
  }
  const credentials = credentialsOf(settings);
  if (!settings.S3_ENDPOINT || !credentials || !settings.S3_BUCKET) {
    throw new Error(
      "STORAGE_DRIVER=s3 needs S3_ENDPOINT, S3_BUCKET, and S3_ACCESS_KEY with S3_SECRET_KEY, or S3_CREDENTIALS=machine",
    );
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

function credentialsOf(
  settings: FileSettings,
): S3Config["credentials"] | undefined {
  if (settings.S3_CREDENTIALS === "machine") return "machine";
  const { S3_ACCESS_KEY: accessKey, S3_SECRET_KEY: secretKey } = settings;
  return accessKey && secretKey ? { accessKey, secretKey } : undefined;
}
