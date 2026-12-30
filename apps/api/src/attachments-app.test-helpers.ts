/** The files' routes alone, on a migrated database and a folder of their own. */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { registerAttachmentRoutes } from "./attachments.js";
import { keyRing } from "./auth/key-ring.js";
import { DiskStore } from "./files/index.js";
import { uploadSlots } from "./upload-slots.js";

export async function attachmentsApp(
  db: Parameters<typeof registerAttachmentRoutes>[1]["db"],
): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await registerAttachmentRoutes(app, {
    db,
    files: new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-"))),
    encryptionKey: keyRing(randomBytes(32)),
    uploads: uploadSlots(4),
  });
  return app;
}
