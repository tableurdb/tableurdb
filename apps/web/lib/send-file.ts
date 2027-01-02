import { NoFault } from "./no-fault";
import { reach } from "./reach";

/** A file a form sent ahead of its answer: the key the answer names, and what the form shows. */
export type SentFile = { key: string; filename: string; size: number };

/** Why the server refused a file, from its answer. */
type FileRefusal =
  "too_large" | "full" | "unavailable" | "busy" | "too_many" | "refused";

/** A quota of storage the file would pass (ADR 0136), or a volume with no room left. */
const FULL = new Set([
  "base_storage_full",
  "account_storage_full",
  "instance_storage_full",
]);

export class FileRefused extends NoFault {
  constructor(
    readonly reason: FileRefusal,
    /** The server's code, which `useErrorText` says in words. */
    readonly code?: string,
    /** The most bytes a file may weigh, for one that weighs more. */
    readonly most?: number,
  ) {
    super(reason);
    this.name = "FileRefused";
  }
}

export function refusalOf(status: number, code?: string): FileRefusal {
  if (code !== undefined && FULL.has(code)) return "full";
  // A 503 too, but no count of uploads: the store did not answer.
  if (code === "storage_unavailable") return "unavailable";
  if (status === 413) return "too_large";
  if (status === 503) return "busy";
  if (status === 429) return "too_many";
  return "refused";
}

/** Where a public form's link sends a file for one of its fields (ADR 0062). */
export function formFileUrl(
  token: string,
  field: string,
  /** The answer it corrects, by its key (ADR 0308). */
  answer?: string,
): string {
  const corrected = answer ? `&answer=${encodeURIComponent(answer)}` : "";
  return `/api/shares/${encodeURIComponent(token)}/attachments?field=${encodeURIComponent(field)}${corrected}`;
}

/** Where a member sends a file for a field of a table. */
export function tableFileUrl(tableId: string, field: string): string {
  return `/api/attachments?tableId=${encodeURIComponent(tableId)}&field=${encodeURIComponent(field)}`;
}

/** Where whoever may comment on a table sends a file for a comment (ADR 0272). */
export function commentFileUrl(tableId: string): string {
  return `/api/attachments?tableId=${encodeURIComponent(tableId)}&for=comment`;
}

/**
 * What a cell, or a comment, that already holds `held` files of the `most` it
 * may can still take of those chosen, and how many are left out: nothing is
 * sent that would be refused afterwards.
 */
export function filesThatFit<T>(
  chosen: readonly T[],
  held: number,
  most: number,
): { fit: T[]; left: number } {
  const room = Math.max(0, most - held);
  return {
    fit: chosen.slice(0, room),
    left: Math.max(0, chosen.length - room),
  };
}

/** Refuses a file heavier than the instance takes, before it is sent. */
export function assertWeighs(file: File, most: number | undefined): void {
  if (most !== undefined && file.size > most) {
    throw new FileRefused("too_large", undefined, most);
  }
}

/**
 * A file as a form sends it. Its name goes apart, and before it: a browser
 * writes a quote of the one that goes with the file as `%22`.
 */
export function fileBody(file: File): FormData {
  const body = new FormData();
  body.append("filename", file.name);
  body.append("file", file, file.name);
  return body;
}

/** Sends one file, and returns what the server kept of it. */
export async function sendFile(
  url: string,
  file: File,
  headers?: Record<string, string>,
): Promise<SentFile> {
  const response = await reach(url, {
    method: "POST",
    body: fileBody(file),
    headers,
  });
  if (!response.ok) {
    const answer: unknown = await response.json().catch(() => null);
    const code =
      answer &&
      typeof answer === "object" &&
      "code" in answer &&
      typeof answer.code === "string"
        ? answer.code
        : undefined;
    throw new FileRefused(refusalOf(response.status, code), code);
  }
  const meta = (await response.json()) as SentFile;
  return { key: meta.key, filename: meta.filename, size: meta.size };
}

/** A file that was not kept, and why. */
export type RefusedFile = { name: string; cause: unknown };

/**
 * Sends files one after the other, and tells of each as it arrives: one that
 * is not kept stops none of the others. Returns those refused, for them to be
 * said together: said one by one, each wrote over the one before.
 */
export async function sendEach(
  files: readonly File[],
  send: (file: File) => Promise<SentFile>,
  sent: (file: SentFile) => void,
  /** The most bytes each may weigh, when it is known (`useLargestFile`). */
  most?: number,
): Promise<RefusedFile[]> {
  const refused: RefusedFile[] = [];
  for (const file of files) {
    try {
      assertWeighs(file, most);
      sent(await send(file));
    } catch (cause) {
      refused.push({ name: file.name, cause });
    }
  }
  return refused;
}
