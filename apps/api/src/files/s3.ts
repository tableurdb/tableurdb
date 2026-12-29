import { AppError, ceilingOf } from "@tableurdb/core";
import { Readable } from "node:stream";
import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  NoSuchBucket,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import { agentFor } from "../outbound/fetch.js";
import {
  assertFileKey,
  exactBytes,
  FILE_KEY,
  type FileEntry,
  type FileStore,
  type KeyFolder,
  type StoredFile,
} from "./store.js";
import { Silence, touching, untilSilent } from "./silence.js";
import { storeTrouble } from "./trouble.js";

export type S3Config = {
  endpoint: string;
  region: string;
  /**
   * What opens the store: a pair of keys, or the role of the machine this
   * runs on, whose short-lived keys the client asks for and renews.
   */
  credentials: { accessKey: string; secretKey: string } | "machine";
  bucket: string;
  /**
   * A private authority, as PEM, that signed the store's certificate:
   * trusted for the store alone, beside the system's.
   */
  tlsCa?: string;
  /**
   * Asks the service to encrypt each object it stores: with its own keys
   * (`AES256`), or with a key of its key service (`aws:kms`, the key
   * named or the bucket's default). Off unless the operator asks: not
   * every S3-compatible service accepts it.
   */
  serverSideEncryption?: "AES256" | "aws:kms";
  kmsKeyId?: string;
  /** Told of each call the store did not serve (`storeTrouble`). */
  onUnavailable?: () => void;
};

/**
 * How long the store may keep a call waiting: for its answer, or, while a
 * file streams either way, for its next bytes. Never how long a transfer
 * takes (`silence.ts`).
 */
const SILENCE_MS = ceilingOf("timeout.object_store_ms");
/** What a store may add to that for each MiB of a file it copies by itself. */
const COPY_MS_A_MIB = ceilingOf("timeout.object_store_copy_mib_ms");
/** The pieces a buffer is sent in, each one a sign that the store keeps up. */
const SLICE_BYTES = 65_536;
/** Time to open a TCP/TLS socket to the endpoint. */
const CONNECT_TIMEOUT_MS = ceilingOf("timeout.object_store_connect_ms");

/**
 * Any S3-compatible service: AWS, Scaleway, OVH, Ceph, Garage, SeaweedFS,
 * RustFS. Path-style addressing, so a bucket name needs no DNS entry.
 * Checksums are sent only where S3 requires them: the SDK's default adds
 * trailing checksums to streamed uploads, which many compatible services
 * refuse. The length of every upload is still fixed in advance.
 */
export class S3Store implements FileStore {
  readonly driver = "s3" as const;
  private readonly client: S3Client;

  constructor(private readonly config: S3Config) {
    const agent = agentFor(config.tlsCa);
    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      maxAttempts: 3,
      requestHandler: new NodeHttpHandler({
        connectionTimeout: CONNECT_TIMEOUT_MS,
        requestTimeout: SILENCE_MS,
        ...(agent ? { httpsAgent: agent } : {}),
      }),
      // Without keys, the client asks the machine: a task's or a pod's
      // role, then the instance's, each given a second to answer.
      ...(config.credentials === "machine"
        ? {}
        : {
            credentials: {
              accessKeyId: config.credentials.accessKey,
              secretAccessKey: config.credentials.secretKey,
            },
          }),
    });
  }

  /**
   * A failure of a call to the store, as a person is told it: a store
   * that did not serve it is `storage_unavailable`, the store's own error
   * kept as its cause, for the log and for Health. Anything else stays
   * what it was.
   */
  private failure(error: unknown): unknown {
    if (!storeTrouble(error)) return error;
    this.config.onUnavailable?.();
    return new AppError("storage_unavailable", { cause: error });
  }

  /** What every upload asks of the service's encryption. */
  private get encryption() {
    const { serverSideEncryption, kmsKeyId } = this.config;
    if (!serverSideEncryption) return {};
    return {
      ServerSideEncryption: serverSideEncryption,
      ...(serverSideEncryption === "aws:kms" && kmsKeyId
        ? { SSEKMSKeyId: kmsKeyId }
        : {}),
    };
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.putFile(key, {
      body: Readable.from(slices(body)),
      size: body.length,
      contentType,
    });
  }

  async putFile(key: string, file: StoredFile): Promise<void> {
    assertFileKey(key);
    const silence = new Silence(SILENCE_MS);
    const body = Readable.from(
      touching(exactBytes(file.body, file.size), silence),
    );
    // The SDK pipes the body into the request without watching it: a
    // body that fails would leave the request waiting for its bytes.
    let fail: (error: Error) => void = () => undefined;
    const failed = new Promise<never>((_resolve, reject) => {
      fail = reject;
    });
    failed.catch(() => undefined);
    const onError = (error: Error) => {
      silence.abort(error);
      fail(error);
    };
    body.once("error", onError);
    try {
      await Promise.race([
        this.client
          .send(
            new PutObjectCommand({
              Bucket: this.config.bucket,
              Key: key,
              Body: body,
              ContentLength: file.size,
              ContentType: file.contentType,
              ...this.encryption,
            }),
            { abortSignal: silence.signal },
          )
          .catch((error: unknown) => {
            throw this.failure(error);
          }),
        failed,
      ]);
    } finally {
      silence.end();
      body.off("error", onError);
      body.destroy();
    }
  }

  /**
   * The file as it streams from the store: the wait for its answer and each
   * wait for its next bytes are bounded, the whole read is not.
   */
  async open(key: string) {
    assertFileKey(key);
    const silence = new Silence(SILENCE_MS);
    let response;
    try {
      response = await this.client.send(
        new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
        { abortSignal: silence.signal },
      );
    } catch (error) {
      if (error instanceof NoSuchKey) return undefined;
      throw this.failure(error);
    } finally {
      silence.end();
    }
    if (!(response.Body instanceof Readable)) return undefined;
    const body = untilSilent(response.Body, SILENCE_MS, (error) =>
      this.failure(error),
    );
    return {
      body: Readable.from(body, { objectMode: false }),
      contentType: response.ContentType ?? "application/octet-stream",
      size: response.ContentLength ?? 0,
    };
  }

  /**
   * The store copies without a word, or none this can hear: it is given the
   * time a slow one takes for so many bytes.
   */
  async copy(from: string, to: string, size: number): Promise<boolean> {
    assertFileKey(from);
    assertFileKey(to);
    const { bucket: Bucket } = this.config;
    const ms = SILENCE_MS + Math.ceil((size / 1_048_576) * COPY_MS_A_MIB);
    try {
      await this.client.send(
        new CopyObjectCommand({
          Bucket,
          Key: to,
          CopySource: `${encodeURIComponent(Bucket)}/${from}`,
          ...this.encryption,
        }),
        { abortSignal: AbortSignal.timeout(ms) },
      );
      return true;
    } catch (error) {
      if (error instanceof NoSuchKey || error instanceof NotFound) return false;
      throw this.failure(error);
    }
  }

  async delete(key: string): Promise<void> {
    assertFileKey(key);
    try {
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(SILENCE_MS) },
      );
    } catch (error) {
      throw this.failure(error);
    }
  }

  async *list(folder?: KeyFolder): AsyncIterable<FileEntry> {
    let token: string | undefined;
    do {
      let page;
      try {
        page = await this.client.send(
          new ListObjectsV2Command({
            Bucket: this.config.bucket,
            ContinuationToken: token,
            ...(folder ? { Prefix: folder } : {}),
          }),
          { abortSignal: AbortSignal.timeout(SILENCE_MS) },
        );
      } catch (error) {
        // A bucket not created yet holds no files.
        if (error instanceof NoSuchBucket) return;
        throw this.failure(error);
      }
      for (const item of page.Contents ?? []) {
        if (!item.Key || !FILE_KEY.test(item.Key)) continue;
        yield {
          key: item.Key,
          size: item.Size ?? 0,
          modifiedAt: item.LastModified ?? new Date(),
        };
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }

  /** A failed upload stores no object: nothing is ever left behind. */
  tidy(_before: Date): Promise<number> {
    return Promise.resolve(0);
  }

  /**
   * Creates the bucket when the store answers that it is missing. Health
   * asks this while its page waits: the store has the time it takes to be
   * reached to answer, and one that cannot serve is said to be so, with no
   * bucket asked for.
   */
  async check(): Promise<void> {
    const held = await this.holdsBucket().catch((error: unknown) => {
      throw this.failure(error);
    });
    if (held) return;
    try {
      await this.client.send(
        new CreateBucketCommand({ Bucket: this.config.bucket }),
        { abortSignal: AbortSignal.timeout(SILENCE_MS) },
      );
    } catch (error) {
      if (storeTrouble(error)?.kind !== "refused") throw this.failure(error);
      // Keys that may not make a bucket: the one named is not there.
      const missing = new NoSuchBucket({
        message: "The bucket is missing, and was not created",
        $metadata: {},
      });
      throw this.failure(Object.assign(missing, { cause: error }));
    }
  }

  /**
   * Whether the store holds the bucket. A refusal of the first question
   * comes with no reason, its answer having no body: the second, which a
   * key of one bucket may ask, says it.
   */
  private async holdsBucket(): Promise<boolean> {
    const { bucket: Bucket } = this.config;
    const signal = AbortSignal.timeout(CONNECT_TIMEOUT_MS);
    try {
      await this.client.send(new HeadBucketCommand({ Bucket }), {
        abortSignal: signal,
      });
      return true;
    } catch (error) {
      if (error instanceof NotFound) return false;
      if (storeTrouble(error)?.kind !== "refused") throw error;
    }
    try {
      await this.client.send(new ListObjectsV2Command({ Bucket, MaxKeys: 1 }), {
        abortSignal: signal,
      });
      return true;
    } catch (error) {
      if (error instanceof NoSuchBucket) return false;
      throw error;
    }
  }
}

/** A buffer as the pieces a request sends it in, without copying it. */
function* slices(bytes: Buffer): Generator<Buffer> {
  for (let at = 0; at < bytes.length; at += SLICE_BYTES) {
    yield bytes.subarray(at, at + SLICE_BYTES);
  }
}
