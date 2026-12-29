/** A store for a test that keeps no file: nothing makes its folder. */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiskStore } from "./disk.js";

export const emptyStore = new DiskStore(join(tmpdir(), "tableurdb-no-files"));
