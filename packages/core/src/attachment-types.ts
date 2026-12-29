/**
 * Attachment MIME policy shared by the API (serve / sniff) and the web
 * preview. Every accepted type has a preview kind; anything else is a
 * download only. What an administrator may refuse (ROADMAP #39) is a
 * list of extensions, and kinds of file told by their first bytes,
 * whatever their name: nothing refused means every file is taken.
 */

export const ATTACHMENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain",
] as const;
type AttachmentPreviewKind = "image" | "pdf" | "text";

const IMAGE_TYPES = new Set<string>([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

const INLINE_TYPES = new Set<string>(ATTACHMENT_TYPES);

/** A file extension as stored: lower case, with the leading dot. */
export function normalizeAttachmentExtension(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const withDot = trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
  // Letters and digits only after the dot; no path tricks.
  if (!/^\.[a-z0-9]{1,16}$/.test(withDot)) return null;
  return withDot;
}

/** A name without the dots and spaces it ends with, in one pass. */
function withoutTrailingDots(name: string): string {
  let end = name.length;
  while (end > 0 && (name[end - 1] === "." || name[end - 1] === " ")) end -= 1;
  return name.slice(0, end);
}

/** Extension of a file name, or null when it has none. */
export function attachmentExtensionOf(filename: string): string | null {
  // Dots and spaces at the end of a name are dropped when it is saved on
  // Windows: what comes before them is the extension it opens with.
  const base = withoutTrailingDots(filename.split(/[/\\]/).pop() ?? filename);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return null;
  return normalizeAttachmentExtension(base.slice(dot));
}

/**
 * Kinds of file an administrator may refuse whatever they are named,
 * each told by its first bytes. A file of no kind here is one of the six
 * previewed types or a download, and is never refused for what it is.
 */
export const ATTACHMENT_REFUSABLE_KINDS = [
  "program",
  "script",
  "page",
] as const;
export type AttachmentRefusableKind =
  (typeof ATTACHMENT_REFUSABLE_KINDS)[number];

/** Bytes read from the start of a file to tell its kind. */
export const ATTACHMENT_HEAD_BYTES = 512;

/** Starts of a program: Windows, Linux and other Unix systems, macOS. */
const PROGRAM_MAGIC: readonly (readonly number[])[] = [
  [0x4d, 0x5a], // MZ: a Windows executable or library.
  [0x7f, 0x45, 0x4c, 0x46], // ELF.
  [0xfe, 0xed, 0xfa, 0xce], // Mach-O, 32 and 64 bits, both byte orders.
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe], // A universal macOS binary, or a Java class.
];

/** Opening tags of a page a browser would run. */
const PAGE_START = /^<(?:!doctype\s+html|html|head|body|script|svg)[\s>/]/i;

function startsWith(head: Uint8Array, magic: readonly number[]): boolean {
  return (
    head.length >= magic.length && magic.every((byte, at) => head[at] === byte)
  );
}

/**
 * The start of a file as text: UTF-16 by its byte order mark, or by the
 * empty byte beside its first character; otherwise one character a byte,
 * which keeps every ASCII tag where it stands whatever surrounds it.
 */
function headText(head: Uint8Array): string {
  if (startsWith(head, [0xff, 0xfe])) {
    return new TextDecoder("utf-16le").decode(head.subarray(2));
  }
  if (startsWith(head, [0xfe, 0xff])) {
    return new TextDecoder("utf-16be").decode(head.subarray(2));
  }
  if (head[0] !== 0 && head[1] === 0) {
    return new TextDecoder("utf-16le").decode(head);
  }
  if (head[0] === 0 && head[1] !== 0) {
    return new TextDecoder("utf-16be").decode(head);
  }
  const offset = startsWith(head, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  return String.fromCharCode(...head.subarray(offset));
}

/** Where a declaration that opens `text` ends, past its inner subset. */
function doctypeEnd(text: string): number {
  const inner = text.indexOf("[");
  const close = text.indexOf(">");
  if (inner === -1 || close < inner) return close === -1 ? -1 : close + 1;
  const end = text.indexOf("]>", inner);
  return end === -1 ? -1 : end + 2;
}

/**
 * What `text` starts with past comments, prologues, and a declaration
 * that is not a page's own: a browser reads through them to the first
 * tag. Null when one of them is still open where the bytes read stop.
 */
function firstTag(text: string): string | null {
  let rest = text.trimStart();
  for (;;) {
    let end: number;
    if (rest.startsWith("<!--")) {
      const close = rest.indexOf("-->", 4);
      end = close === -1 ? -1 : close + 3;
    } else if (rest.startsWith("<?")) {
      const close = rest.indexOf("?>", 2);
      end = close === -1 ? -1 : close + 2;
    } else if (/^<!doctype\s/i.test(rest) && !PAGE_START.test(rest)) {
      end = doctypeEnd(rest);
    } else {
      return rest;
    }
    if (end === -1) return null;
    rest = rest.slice(end).trimStart();
  }
}

/**
 * The kind of a file, from its first bytes, or null when it is none of
 * those an administrator may refuse.
 */
export function attachmentKindOf(
  head: Uint8Array,
): AttachmentRefusableKind | null {
  if (PROGRAM_MAGIC.some((magic) => startsWith(head, magic))) return "program";
  const text = headText(head);
  if (text.startsWith("#!")) return "script";
  const tag = firstTag(text);
  return tag === null || PAGE_START.test(tag) ? "page" : null;
}

/**
 * Whether a file is refused by the administrator's rules: its extension,
 * or its kind told by its bytes. Nothing refused refuses nothing.
 */
export function attachmentIsRefused(input: {
  filename: string;
  head: Uint8Array;
  refusedExtensions: readonly string[];
  refusedKinds: readonly AttachmentRefusableKind[];
}): boolean {
  if (input.refusedKinds.length > 0) {
    const kind = attachmentKindOf(input.head);
    if (kind && input.refusedKinds.includes(kind)) return true;
  }
  const ext = attachmentExtensionOf(input.filename);
  if (!ext) return false;
  return input.refusedExtensions.some(
    (entry) => normalizeAttachmentExtension(entry) === ext,
  );
}

export function isImageAttachmentMime(mime: string): boolean {
  return IMAGE_TYPES.has(mime.toLowerCase());
}

export function isInlineAttachmentMime(mime: string): boolean {
  return INLINE_TYPES.has(mime.toLowerCase());
}

export function attachmentPreviewKind(
  mime: string,
): AttachmentPreviewKind | null {
  const type = mime.toLowerCase();
  if (IMAGE_TYPES.has(type)) return "image";
  if (type === "application/pdf") return "pdf";
  if (type === "text/plain") return "text";
  return null;
}

/** The kinds of file a field may ask for. */
export const FILE_KINDS = [
  "image",
  "pdf",
  "document",
  "spreadsheet",
  "presentation",
  "audio",
  "video",
] as const;
export type FileKind = (typeof FILE_KINDS)[number];

/**
 * The extensions of each kind, but those of the images drawn here and of a
 * PDF: these are told by the file's first bytes, never by its name.
 */
const KIND_EXTENSIONS: Readonly<Record<FileKind, readonly string[]>> = {
  image: [".avif", ".bmp", ".heic", ".heif", ".svg", ".tif", ".tiff"],
  pdf: [],
  document: [".doc", ".docm", ".docx", ".md", ".odt", ".pages", ".rtf", ".txt"],
  spreadsheet: [".csv", ".numbers", ".ods", ".tsv", ".xls", ".xlsm", ".xlsx"],
  presentation: [".key", ".odp", ".ppt", ".pptm", ".pptx"],
  audio: [".aac", ".flac", ".m4a", ".mp3", ".oga", ".ogg", ".opus", ".wav"],
  video: [".avi", ".m4v", ".mkv", ".mov", ".mp4", ".webm"],
};

const KIND_OF_EXTENSION: ReadonlyMap<string, FileKind> = new Map(
  FILE_KINDS.flatMap((kind) =>
    KIND_EXTENSIONS[kind].map((extension) => [extension, kind] as const),
  ),
);

/**
 * The kind of a file as it is kept: by what it holds where its bytes said so
 * (`mime`), else by its name. A name that ends in `.pdf` or `.png` over
 * something else is of no kind.
 */
export function fileKindOf(file: {
  filename: string;
  mime: string;
}): FileKind | undefined {
  if (isImageAttachmentMime(file.mime)) return "image";
  if (file.mime.toLowerCase() === "application/pdf") return "pdf";
  return KIND_OF_EXTENSION.get(attachmentExtensionOf(file.filename) ?? "");
}

/** Whether a field that takes these kinds takes this file; any when it says none. */
export function takesFile(
  accepts: readonly FileKind[] | undefined,
  file: { filename: string; mime: string },
): boolean {
  if (!accepts) return true;
  const kind = fileKindOf(file);
  return kind !== undefined && accepts.includes(kind);
}

/**
 * What a browser's file dialog is told to offer (`accept`). A photograph in
 * HEIC is taken and not offered: a phone that is not asked for one sends it
 * as a JPEG, which every browser draws.
 */
export function offeredFiles(
  accepts: readonly FileKind[] | undefined,
): string | undefined {
  return accepts
    ?.flatMap((kind) => [
      ...(kind === "image" ? IMAGE_TYPES : []),
      ...(kind === "pdf" ? ["application/pdf"] : []),
      ...KIND_EXTENSIONS[kind].filter(
        (extension) => !/^\.hei[cf]$/.test(extension),
      ),
    ])
    .join(",");
}
