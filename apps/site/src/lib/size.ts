import { readFileSync } from "node:fs";

/** A WebP picture's size, read from its header (lossy, VP8). */
export function imageSizeFromFile(path: string): {
  width: number;
  height: number;
} {
  const file = readFileSync(path);
  const kind = file.toString("latin1", 12, 16);
  if (kind === "VP8 ") {
    return {
      width: file.readUInt16LE(26) & 0x3fff,
      height: file.readUInt16LE(28) & 0x3fff,
    };
  }
  if (kind === "VP8X") {
    return {
      width: file.readUIntLE(24, 3) + 1,
      height: file.readUIntLE(27, 3) + 1,
    };
  }
  throw new Error(`${path}: a kind of WebP this does not read (${kind})`);
}
