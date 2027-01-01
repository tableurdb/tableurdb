import type { S3Config } from "./s3.js";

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

/** What a store of objects cannot be opened without. */
export const STORE_NEEDS =
  "STORAGE_DRIVER=s3 needs S3_ENDPOINT, S3_BUCKET, and S3_ACCESS_KEY with S3_SECRET_KEY, or S3_CREDENTIALS=machine";

/**
 * What is missing of the store the settings name, said before anything is
 * changed: a start opens it once the migrations have run.
 */
export function storeLacks(settings: FileSettings): string | null {
  if (settings.STORAGE_DRIVER === "disk") return null;
  return settings.S3_ENDPOINT && settings.S3_BUCKET && credentialsOf(settings)
    ? null
    : STORE_NEEDS;
}

/** What opens the store: the machine's role, or the two keys together. */
export function credentialsOf(
  settings: FileSettings,
): S3Config["credentials"] | undefined {
  if (settings.S3_CREDENTIALS === "machine") return "machine";
  const { S3_ACCESS_KEY: accessKey, S3_SECRET_KEY: secretKey } = settings;
  return accessKey && secretKey ? { accessKey, secretKey } : undefined;
}
