/** What the tests of the object store share: its settings, and a service that answers. */
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { S3Store, type S3Config } from "./s3.js";

export const config: S3Config = {
  endpoint: "https://s3.example.com",
  region: "eu-west-3",
  credentials: { accessKey: "a", secretKey: "b" },
  bucket: "files",
};
export const KEY = `att${"a".repeat(32)}`;

/** A service on this machine that answers each request as `answer` says. */
export async function serviceAt(
  answer: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ store: S3Store; endpoint: string; close: () => Promise<void> }> {
  const server = createServer(answer);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  const endpoint = `http://127.0.0.1:${String(port)}`;
  return {
    store: new S3Store({ ...config, endpoint }),
    endpoint,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}
