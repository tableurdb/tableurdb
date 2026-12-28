import { describe, expect, it } from "vitest";
import { createFileStore, type FileSettings } from "./index.js";

const s3: FileSettings = {
  STORAGE_DRIVER: "s3",
  STORAGE_PATH: "/data/files",
  S3_ENDPOINT: "https://s3.example.com",
  S3_BUCKET: "files",
  S3_CREDENTIALS: "keys",
};

describe("createFileStore", () => {
  it("opens an object store by its two keys, or by the machine's role", () => {
    const keys = { S3_ACCESS_KEY: "a", S3_SECRET_KEY: "b" };
    expect(createFileStore({ ...s3, ...keys }).driver).toBe("s3");
    expect(createFileStore({ ...s3, S3_CREDENTIALS: "machine" }).driver).toBe(
      "s3",
    );
  });

  it("refuses one without its address, its bucket, or what opens it", () => {
    const role = { ...s3, S3_CREDENTIALS: "machine" } as const;
    for (const lacking of [
      s3,
      { ...s3, S3_ACCESS_KEY: "a" },
      { ...role, S3_ENDPOINT: undefined },
      { ...role, S3_BUCKET: undefined },
    ]) {
      expect(() => createFileStore(lacking)).toThrow(/STORAGE_DRIVER=s3 needs/);
    }
  });
});
