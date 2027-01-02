/**
 * The certificate TableurDB serves (ADR 0029). The operator's own, when
 * they give one; otherwise one from the instance's own authority, made at
 * the first start and kept in `TLS_DIR`:
 *
 * - `authority.crt`: the authority people install once on workstations,
 *   limited to the instance's names (see certificate.ts);
 * - `server.crt`: the certificate served, renewed a month before it ends
 *   or when the names change;
 * - `*.key.enc`: their private keys, encrypted with AUTH_ENCRYPTION_KEY, so
 *   a copy of the volume alone gives neither away;
 * - `served.crt`: the operator's, once it is the one served.
 */
import type { KeyRing } from "../auth/key-ring.js";
import { createPrivateKey, randomBytes, X509Certificate } from "node:crypto";
import {
  chmod,
  chown,
  constants,
  link,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import { encryptSecret, openSecret } from "../auth/crypto.js";
import { SettingRefused } from "../env.js";
import { issueAuthority, issueServer, type Issued } from "./certificate.js";

export type TlsSettings = {
  PUBLIC_URL: string;
  AUTH_ENCRYPTION_KEY: KeyRing;
  TLS_DIR: string;
  TLS_CERT_FILE?: string | undefined;
  TLS_KEY_FILE?: string | undefined;
  TLS_NAMES: readonly string[];
};

type CertificateInfo = {
  fingerprint: string;
  expires: string;
  names: string[];
};

/** What the server serves, and what administrators are shown of it. */
export type TlsState = {
  /** `operator`: the operator's certificate; `local`: the instance's authority. */
  mode: "operator" | "local";
  key: string;
  /** The certificate chain served. */
  cert: string;
  server: CertificateInfo;
  /** The authority to install, in local mode. */
  authority?: CertificateInfo & { cert: string };
  /** When the operator's files last changed, to reload them. */
  stamp?: string;
};

const RENEW_BEFORE_MS = 30 * 86_400_000;
const AUTHORITY_NAME = "TableurDB local authority";

/**
 * How often the server asks whether its certificate changed: a look at two
 * files' times for the operator's, a date in memory for its own.
 */
export const TLS_CHECK_MS = 60_000;

/**
 * A private key file is there and no key given opens it: another
 * AUTH_ENCRYPTION_KEY, or a damaged file. Replaced, it would cost every
 * workstation its trust in the instance, for a key that may come back: the
 * start stops instead, with nothing written.
 */
export class TlsKeyUnreadable extends Error {
  constructor(file: string) {
    super(
      `${file}: no key given opens it, so nothing was changed. Set the AUTH_ENCRYPTION_KEY that sealed it, or add that key to AUTH_ENCRYPTION_PREVIOUS_KEYS. If it is truly lost, tableurdb tls reset --yes sets the certificates aside and the next start issues new ones, which every workstation must install again (docs/operations.md).`,
    );
    this.name = "TlsKeyUnreadable";
  }
}

function info(cert: X509Certificate): CertificateInfo {
  return {
    fingerprint: cert.fingerprint256,
    expires: new Date(cert.validTo).toISOString(),
    names: (cert.subjectAltName ?? "")
      .split(", ")
      .map((entry) => entry.replace(/^(DNS|IP Address):/, ""))
      .filter(Boolean),
  };
}

function covers(cert: X509Certificate, name: string): boolean {
  return isIP(name)
    ? cert.checkIP(name) !== undefined
    : cert.checkHost(name) !== undefined;
}

/** The names the server certificate covers: the public address, this machine, and the operator's extra ones. */
export function serverNames(settings: TlsSettings): string[] {
  const host = new URL(settings.PUBLIC_URL).hostname.replace(/^\[|\]$/g, "");
  return [
    ...new Set(
      [host, "localhost", "127.0.0.1", "::1", ...settings.TLS_NAMES].map(
        (name) => name.toLowerCase(),
      ),
    ),
  ];
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** A name of its own: two containers on one volume can both be process 1. */
const beside = (path: string) =>
  `${path}.${randomBytes(6).toString("hex")}.tmp`;

/** Writes beside, then renames: a crash never leaves half a file. */
async function writeAtomic(path: string, content: string, mode: number) {
  const temporary = beside(path);
  await writeFile(temporary, content, { mode });
  await rename(temporary, path);
}

/**
 * Writes a file that is not there yet, whole, and answers what it holds
 * afterwards: this content, or that of the process that got there first.
 */
async function writeOnce(
  path: string,
  content: string,
  mode: number,
): Promise<string> {
  const temporary = beside(path);
  await writeFile(temporary, content, { mode });
  try {
    await link(temporary, path);
    return content;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return await readFile(path, "utf8");
    }
    // A volume that keeps no hard links: written whole, without the race.
    await rename(temporary, path);
    return content;
  } finally {
    await rm(temporary, { force: true });
  }
}

function sealed(key: string, secret: KeyRing): string {
  const { ciphertext, nonce } = encryptSecret(key, secret, "tls");
  return JSON.stringify({
    nonce: nonce.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  });
}

/** The private key in a `*.key.enc` file, and the key that sealed it. */
function opened(
  text: string,
  secret: KeyRing,
): ReturnType<typeof openSecret> | undefined {
  try {
    const parsed = JSON.parse(text) as { nonce?: string; ciphertext?: string };
    if (!parsed.nonce || !parsed.ciphertext) return undefined;
    return openSecret(
      Buffer.from(parsed.ciphertext, "base64"),
      Buffer.from(parsed.nonce, "base64"),
      secret,
      "tls",
    );
  } catch {
    // Another key, or a damaged file.
    return undefined;
  }
}

/** The private key, or undefined when no key of the ring opens it. */
function unsealed(text: string, secret: KeyRing): string | undefined {
  return opened(text, secret)?.plaintext;
}

/** An authority's private key, which is never replaced for want of opening. */
function authorityKey(text: string, secret: KeyRing, file: string): string {
  const key = unsealed(text, secret);
  if (key === undefined) throw new TlsKeyUnreadable(file);
  return key;
}

/** The certificate `text` holds, when `key` is its private key. */
function certificateOf(
  text: string | undefined,
  key: string,
): X509Certificate | undefined {
  if (!text) return undefined;
  try {
    const cert = new X509Certificate(text);
    return cert.checkPrivateKey(createPrivateKey(key)) ? cert : undefined;
  } catch {
    // A damaged file: a certificate to make again from the key.
    return undefined;
  }
}

/**
 * Seals a private key file of the certificates folder again under the
 * current key, when an earlier one sealed it (ADR 0066). Answers which
 * key holds it now; `unreadable` when no key of the ring opens it (left
 * as it is: an authority's then stops the next start, see TlsKeyUnreadable);
 * `forbidden` when the file belongs to another account than the one
 * asking, as the internal authority's does in the compose stack.
 * A file rewritten keeps its owner, whoever rewrites it.
 */
export async function resealTlsKey(
  dir: string,
  name: string,
  secret: KeyRing,
  write: boolean,
): Promise<
  { keyId: string | null; rewritten: boolean } | "unreadable" | "forbidden"
> {
  const path = join(dir, name);
  let text: string | undefined;
  try {
    text = await readText(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") return "forbidden";
    throw error;
  }
  const key = text ? opened(text, secret) : undefined;
  if (!key) return "unreadable";
  if (key.keyId === secret.currentId || !write) {
    return { keyId: key.keyId, rewritten: false };
  }
  const owner = await stat(path);
  await writeAtomic(path, sealed(key.plaintext, secret), owner.mode & 0o777);
  // Rewritten as root, a file of the app's account must stay the app's:
  // it could not read its own key at its next start.
  if (owner.uid !== process.getuid?.()) {
    await chown(path, owner.uid, owner.gid);
  }
  return { keyId: secret.currentId, rewritten: true };
}

/**
 * The internal authority's key is root's in the compose stack, and the
 * app's account reads neither it nor, as root without capabilities, the
 * folder. The one-shot `certs`, which may, notes beside it which key seals
 * it: that is no secret, and `keys status` can then count it.
 */
const INTERNAL_KEY = "internal-authority.key.enc";
const sealedByFile = (name: string) => name.replace(/\.key\.enc$/, ".key.id");

/** Which key seals a key file its reader may not open, when one was noted. */
export async function sealedBy(
  dir: string,
  name: string,
): Promise<string | null> {
  return (await readText(join(dir, sealedByFile(name))))?.trim() || null;
}

type Log = (message: string) => void;

/**
 * Seals the folder's keys again under the current key, at the start of a
 * stack that was given a new one: nothing else has the rights over all of
 * them, and a key left under the earlier one would be lost with it.
 */
async function sealFolderAgain(dir: string, secret: KeyRing, log: Log) {
  const names = await readdir(dir);
  for (const name of names.filter((item) => item.endsWith(".key.enc"))) {
    const outcome = await resealTlsKey(dir, name, secret, true);
    if (outcome === "unreadable") {
      // The authorities in use were checked first: this is a server's, or
      // the public authority's while the operator's certificate is served.
      log(`${name}: no key given opens it. It is not in use: left as it is.`);
    } else if (outcome !== "forbidden" && outcome.rewritten) {
      log(`${name}: sealed again under ${secret.currentId}`);
    }
  }
}

/**
 * The two authorities an instance keeps. `authority` signs the certificate
 * browsers see, and is what people install. `internal-authority` signs
 * the certificates of the stack's own services (PostgreSQL, RustFS);
 * only TableurDB trusts it, and only for those services' names.
 */
type Kind = "authority" | "internal-authority";

const COMMON_NAMES: Record<Kind, string> = {
  authority: AUTHORITY_NAME,
  "internal-authority": "TableurDB internal authority",
};

/**
 * Who reads a sealed key on the disk. The application's own are read by its
 * group too, which without a container is the one it shares with the backup
 * service (ADR 0251): sealed, they open nothing there. The internal
 * authority's stays its account's alone: the application holds the key that
 * opens it, and must not read it.
 */
const sealedMode = (kind: Kind) => (kind === "authority" ? 0o640 : 0o600);

const writeNames = (dir: string, kind: Kind, names: readonly string[]) =>
  writeAtomic(
    join(dir, `${kind}.json`),
    `${JSON.stringify({ names }, null, 2)}\n`,
    0o644,
  );

/**
 * Stops before anything is written when the key of an authority in use
 * does not open. With the operator's certificate the public authority is
 * not: a key of it left from before stops nothing, until it is needed.
 */
async function assertAuthoritiesOpen(
  dir: string,
  secret: KeyRing,
  operatorCertificate: boolean,
) {
  const kinds: Kind[] = operatorCertificate
    ? ["internal-authority"]
    : ["authority", "internal-authority"];
  for (const kind of kinds) {
    const file = `${kind}.key.enc`;
    const text = await readText(join(dir, file));
    if (text !== undefined) authorityKey(text, secret, file);
  }
}

/**
 * A first authority. Several processes may start on one empty volume: the
 * first key written is the instance's, and the others take it. What it may
 * vouch for is written before it, for whoever finds the key.
 */
async function firstAuthorityKey(
  settings: TlsSettings,
  kind: Kind,
  names: readonly string[],
): Promise<string> {
  const file = `${kind}.key.enc`;
  const made = issueAuthority({ commonName: COMMON_NAMES[kind], names });
  await writeNames(settings.TLS_DIR, kind, names);
  const stored = await writeOnce(
    join(settings.TLS_DIR, file),
    sealed(made.key, settings.AUTH_ENCRYPTION_KEY),
    sealedMode(kind),
  );
  return authorityKey(stored, settings.AUTH_ENCRYPTION_KEY, file);
}

async function localAuthority(
  settings: TlsSettings,
  names: readonly string[],
  log: Log,
  kind: Kind = "authority",
): Promise<{
  issued: Issued;
  cert: X509Certificate;
  fresh: boolean;
  /** The names it may vouch for: its name constraints. */
  permitted: string[];
}> {
  const dir = settings.TLS_DIR;
  const keyFile = `${kind}.key.enc`;
  const certText = await readText(join(dir, `${kind}.crt`));
  const keyText = await readText(join(dir, keyFile));
  const key =
    keyText === undefined
      ? await firstAuthorityKey(settings, kind, names)
      : authorityKey(keyText, settings.AUTH_ENCRYPTION_KEY, keyFile);
  const cert = certificateOf(certText, key);
  if (!cert || certText === undefined) {
    // A first start, one stopped between the two files, or another process
    // on the same volume: the certificate follows the key that is kept.
    const made = issueAuthority({
      commonName: COMMON_NAMES[kind],
      names,
      key: createPrivateKey(key),
    });
    await writeNames(dir, kind, names);
    const path = join(dir, `${kind}.crt`);
    let stored = made.cert;
    if (certText === undefined) {
      stored = await writeOnce(path, made.cert, 0o644);
    } else {
      await writeAtomic(path, made.cert, 0o644);
    }
    return {
      issued: { cert: stored, key },
      cert: new X509Certificate(stored),
      fresh: true,
      permitted: [...names],
    };
  }
  const permitted = JSON.parse(
    (await readText(join(dir, `${kind}.json`))) ?? "{}",
  ) as { names?: string[] };
  const allowed = new Set(permitted.names ?? []);
  const valid =
    new Date(cert.validTo).getTime() - Date.now() > 365 * 86_400_000;
  if (valid && names.every((name) => allowed.has(name))) {
    return {
      issued: { cert: certText, key },
      cert,
      fresh: false,
      permitted: [...allowed],
    };
  }
  // The stack's services keep serving the certificate they read at
  // their start, and whoever checks them reads the authority again at
  // any time. A new key would leave every running service refused
  // until it restarts: the internal authority's certificate is made
  // again with the key it has, so what that key signed stays good.
  if (kind === "internal-authority") {
    log(
      "the internal authority does not cover the stack's services any more, or ends within a year: its certificate is renewed, with the key it has",
    );
    const renewed = issueAuthority({
      commonName: COMMON_NAMES[kind],
      names,
      key: createPrivateKey(key),
    });
    await writeAtomic(join(dir, `${kind}.crt`), renewed.cert, 0o644);
    await writeNames(dir, kind, names);
    return {
      issued: { cert: renewed.cert, key },
      cert: new X509Certificate(renewed.cert),
      fresh: true,
      permitted: [...names],
    };
  }
  log(
    "the local authority does not cover the instance's names any more, or ends within a year: issuing a new one, which workstations must install again",
  );
  const issued = issueAuthority({ commonName: COMMON_NAMES[kind], names });
  await writeAtomic(
    join(dir, `${kind}.key.enc`),
    sealed(issued.key, settings.AUTH_ENCRYPTION_KEY),
    sealedMode(kind),
  );
  await writeAtomic(join(dir, `${kind}.crt`), issued.cert, 0o644);
  await writeNames(dir, kind, names);
  return {
    issued,
    cert: new X509Certificate(issued.cert),
    fresh: true,
    permitted: [...names],
  };
}

async function localTls(settings: TlsSettings, log: Log): Promise<TlsState> {
  await mkdir(settings.TLS_DIR, { recursive: true, mode: 0o750 });
  const names = serverNames(settings);
  const authority = await localAuthority(settings, names, log);
  const dir = settings.TLS_DIR;
  const certText = await readText(join(dir, "server.crt"));
  const keyText = await readText(join(dir, "server.key.enc"));
  const key = keyText
    ? unsealed(keyText, settings.AUTH_ENCRYPTION_KEY)
    : undefined;
  let server: Issued | undefined;
  const cert = key === undefined ? undefined : certificateOf(certText, key);
  if (!authority.fresh && cert && certText && key) {
    const current =
      cert.checkIssued(authority.cert) &&
      cert.verify(authority.cert.publicKey) &&
      new Date(cert.validTo).getTime() - Date.now() > RENEW_BEFORE_MS &&
      names.every((name) => covers(cert, name));
    if (current) server = { cert: certText, key };
  }
  if (!server) {
    server = issueServer({
      names,
      authority: {
        cert: authority.issued.cert,
        key: createPrivateKey(authority.issued.key),
        publicKey: authority.cert.publicKey,
        commonName: AUTHORITY_NAME,
      },
    });
    await writeAtomic(
      join(dir, "server.key.enc"),
      sealed(server.key, settings.AUTH_ENCRYPTION_KEY),
      sealedMode("authority"),
    );
    await writeAtomic(join(dir, "server.crt"), server.cert, 0o644);
  }
  return {
    mode: "local",
    key: server.key,
    cert: server.cert + authority.issued.cert,
    server: info(new X509Certificate(server.cert)),
    authority: {
      ...info(authority.cert),
      names: authority.permitted,
      cert: authority.issued.cert,
    },
  };
}

/** An operator's file, or the setting that names it refused. */
async function operatorFile(
  path: string,
  name: string,
): Promise<{ text: string; stamp: number }> {
  try {
    const [text, about] = await Promise.all([
      readFile(path, "utf8"),
      stat(path),
    ]);
    return { text, stamp: about.mtimeMs };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unreadable";
    throw new SettingRefused(`${name} could not be read (${code})`);
  }
}

/** What a PEM text holds, or the setting that names it refused. */
function parsedOr<T>(parse: () => T, refusal: string): T {
  try {
    return parse();
  } catch {
    throw new SettingRefused(refusal);
  }
}

async function operatorTls(
  settings: TlsSettings,
  certFile: string,
  keyFile: string,
  log: Log,
): Promise<TlsState> {
  const [certRead, keyRead] = await Promise.all([
    operatorFile(certFile, "TLS_CERT_FILE"),
    operatorFile(keyFile, "TLS_KEY_FILE"),
  ]);
  const cert = certRead.text;
  const key = keyRead.text;
  // A file that is not a certificate or a key stops the start here.
  const leaf = parsedOr(
    () => new X509Certificate(cert),
    "TLS_CERT_FILE does not hold a PEM certificate",
  );
  const privateKey = parsedOr(
    () => createPrivateKey(key),
    "TLS_KEY_FILE does not hold a PEM private key",
  );
  if (!leaf.checkPrivateKey(privateKey)) {
    throw new SettingRefused("TLS_KEY_FILE is not the key of TLS_CERT_FILE");
  }
  const host = serverNames(settings)[0] ?? "localhost";
  if (!covers(leaf, host)) {
    log(`TLS_CERT_FILE does not name ${host}, the host of PUBLIC_URL`);
  }
  if (new Date(leaf.validTo).getTime() - Date.now() < 14 * 86_400_000) {
    log(`TLS_CERT_FILE ends on ${leaf.validTo}: renew it`);
  }
  return {
    mode: "operator",
    key,
    cert,
    server: info(leaf),
    stamp: `${String(certRead.stamp)}:${String(keyRead.stamp)}`,
  };
}

/** The certificate to serve now, made or renewed as needed. */
export async function loadTls(
  settings: TlsSettings,
  log: Log,
): Promise<TlsState> {
  if (settings.TLS_CERT_FILE && settings.TLS_KEY_FILE) {
    return operatorTls(
      settings,
      settings.TLS_CERT_FILE,
      settings.TLS_KEY_FILE,
      log,
    );
  }
  return localTls(settings, log);
}

/**
 * The certificate to serve after `current`: the same object when nothing
 * changed, else a renewed local one or the operator's new files.
 */
export async function refreshTls(
  settings: TlsSettings,
  current: TlsState,
  log: Log,
): Promise<TlsState> {
  if (current.mode === "operator") {
    const [certStat, keyStat] = await Promise.all([
      stat(settings.TLS_CERT_FILE ?? ""),
      stat(settings.TLS_KEY_FILE ?? ""),
    ]);
    const stamp = `${String(certStat.mtimeMs)}:${String(keyStat.mtimeMs)}`;
    return stamp === current.stamp ? current : loadTls(settings, log);
  }
  const ends = new Date(current.server.expires).getTime();
  return ends - Date.now() > RENEW_BEFORE_MS ? current : loadTls(settings, log);
}

/**
 * Keeps the operator's certificate beside the instance's own once it is the
 * one served. The file it came from may hold, by now, one that was refused
 * for a key that is not its own: `tableurdb health` would know that one
 * alone, and call an instance that goes on serving unhealthy.
 */
export async function keepServed(dir: string, served: TlsState): Promise<void> {
  if (served.mode !== "operator") return;
  await mkdir(dir, { recursive: true, mode: 0o750 });
  await writeAtomic(join(dir, "served.crt"), served.cert, 0o644);
}

const INSTANCE_FILE =
  /^(?:authority|internal-authority|server)\.(?:crt|json|key\.enc|key\.id)$/;

/**
 * For whoever really lost the key that sealed the certificates: moves them
 * to a folder of their own, kept in case the key is found, and the next
 * start issues new ones. Needs no key, and removes nothing.
 */
export async function resetTlsFolder(
  dir: string,
): Promise<{ moved: string[]; folder: string | null }> {
  let present: string[];
  try {
    present = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { moved: [], folder: null };
  }
  const moved = present.filter((name) => INSTANCE_FILE.test(name));
  if (moved.length === 0) return { moved, folder: null };
  const folder = `replaced-${new Date().toISOString().replace(/[-:.]/g, "")}`;
  await mkdir(join(dir, folder));
  // Whatever the umask: without a container, the account that makes the
  // backups reads this folder through its group, as it does the one it is in.
  await chmod(join(dir, folder), 0o750);
  for (const name of moved) {
    await rename(join(dir, name), join(dir, folder, name));
  }
  return { moved, folder };
}

/** A service of the stack that TableurDB reaches over TLS (ADR 0030). */
export type StackService = {
  /** Its name on the stack's network, which its certificate names. */
  name: string;
  /** The user and group it runs as: its key is theirs alone. */
  owner?: { uid: number; gid: number };
  /** PostgreSQL: also a pg_hba.conf that takes TLS connections only. */
  postgres?: boolean;
};

/**
 * The password of the role the application signs in as (ADR 0119), made
 * once and kept: PostgreSQL's copy and the application's, each its service's
 * alone. No operator has to choose or keep it.
 */
export async function issueApplicationPassword(
  out: string,
  database: StackService,
  application: StackService,
): Promise<void> {
  await issuePassword([
    { service: database, dir: join(out, database.name), name: "app_password" },
    {
      service: application,
      dir: join(out, application.name),
      name: "db_password",
    },
  ]);
}

/**
 * The password of the role the backups are read as (ADR 0197), made once
 * and kept: PostgreSQL's copy, and the backup service's in `secret`, a
 * folder the application is not given.
 */
export async function issueBackupPassword(
  out: string,
  database: StackService,
  secret: string,
  owner: NonNullable<StackService["owner"]>,
): Promise<void> {
  await issuePassword([
    {
      service: database,
      dir: join(out, database.name),
      name: "backup_password",
    },
    { service: { name: "backup", owner }, dir: secret, name: "db_password" },
  ]);
}

/**
 * Lets the backup service read the whole certificates folder, by a group
 * of its own. The internal authority's sealed key is `certs`'s alone: the
 * application, which holds the key that opens it, may not read it, and is
 * not in that group. What the application owns the service reads already,
 * as the same user.
 */
export async function shareWithBackups(
  dir: string,
  owner: NonNullable<StackService["owner"]>,
  group: number,
): Promise<void> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() && !entry.isDirectory()) continue;
    // The application may write in this folder, and this runs as root: a
    // link put there in the meantime is not followed, nor a pipe waited on.
    const file = await open(
      join(entry.parentPath, entry.name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const { uid, gid, mode } = await file.stat();
      if (uid === owner.uid) continue;
      const wanted = mode | (entry.isDirectory() ? 0o050 : 0o040);
      if (gid !== group) await file.chown(uid, group);
      if (wanted !== mode) await file.chmod(wanted & 0o7777);
    } finally {
      await file.close();
    }
  }
}

async function issuePassword(
  held: ReadonlyArray<{ service: StackService; dir: string; name: string }>,
): Promise<void> {
  const copies = held.map((copy) => ({
    ...copy,
    path: join(copy.dir, copy.name),
  }));
  let password: string | undefined;
  for (const { path } of copies) {
    password ||= (await readText(path))?.trim();
  }
  const value = password ?? randomBytes(32).toString("hex");
  for (const { service, dir, path } of copies) {
    await mkdir(dir, { recursive: true, mode: 0o750 });
    await writeAtomic(path, `${value}\n`, 0o400);
    if (service.owner) {
      await chown(dir, service.owner.uid, service.owner.gid);
      await chown(path, service.owner.uid, service.owner.gid);
    }
  }
}

/** Over the stack's network, PostgreSQL takes encrypted connections only. */
const PG_HBA = `# Written by TableurDB (ADR 0030): over the network, TLS only.
local   all  all                trust
hostssl all  all  0.0.0.0/0     scram-sha-256
hostssl all  all  ::/0          scram-sha-256
`;

/**
 * Certificates for the stack's services, from the internal authority:
 * `<out>/<name>/<name>_cert.pem` and `<name>_key.pem` (the latter readable
 * by the service's user alone), and `<out>/internal-authority.crt`, which
 * TableurDB trusts for them. Issued anew at each run, for five years.
 */
export async function issueServiceCertificates(
  settings: Pick<TlsSettings, "AUTH_ENCRYPTION_KEY" | "TLS_DIR"> &
    Partial<Pick<TlsSettings, "TLS_CERT_FILE">>,
  services: readonly StackService[],
  out: string,
  log: Log,
): Promise<{ fingerprint: string }> {
  if (services.length === 0) throw new Error("No service to issue for");
  for (const service of services) {
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(service.name)) {
      throw new Error(`${service.name} is not a host name`);
    }
  }
  await mkdir(settings.TLS_DIR, { recursive: true, mode: 0o700 });
  await assertAuthoritiesOpen(
    settings.TLS_DIR,
    settings.AUTH_ENCRYPTION_KEY,
    Boolean(settings.TLS_CERT_FILE),
  );
  await sealFolderAgain(settings.TLS_DIR, settings.AUTH_ENCRYPTION_KEY, log);
  const names = services.map((service) => service.name);
  const authority = await localAuthority(
    { ...settings, PUBLIC_URL: "https://localhost", TLS_NAMES: [] },
    names,
    log,
    "internal-authority",
  );
  await writeAtomic(
    join(settings.TLS_DIR, sealedByFile(INTERNAL_KEY)),
    `${settings.AUTH_ENCRYPTION_KEY.currentId}\n`,
    0o644,
  );
  const signer = {
    cert: authority.issued.cert,
    key: createPrivateKey(authority.issued.key),
    publicKey: authority.cert.publicKey,
    commonName: COMMON_NAMES["internal-authority"],
  };
  await mkdir(out, { recursive: true, mode: 0o755 });
  for (const service of services) {
    const dir = join(out, service.name);
    await mkdir(dir, { recursive: true, mode: 0o750 });
    const issued = issueServer({
      names: [service.name],
      authority: signer,
      days: 5 * 365,
    });
    const files: Array<[string, string, number]> = [
      [`${service.name}_cert.pem`, issued.cert, 0o644],
      [`${service.name}_key.pem`, issued.key, 0o600],
      ...(service.postgres
        ? [["pg_hba.conf", PG_HBA, 0o600] as [string, string, number]]
        : []),
    ];
    for (const [file, content, mode] of files) {
      const path = join(dir, file);
      await writeAtomic(path, content, mode);
      if (service.owner) {
        await chown(path, service.owner.uid, service.owner.gid);
      }
    }
    if (service.owner) await chown(dir, service.owner.uid, service.owner.gid);
  }
  await writeAtomic(
    join(out, "internal-authority.crt"),
    authority.issued.cert,
    0o644,
  );
  return { fingerprint: authority.cert.fingerprint256 };
}
