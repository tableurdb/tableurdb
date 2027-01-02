/**
 * A file of people an administrator adds at once (ROADMAP #36): one line
 * each, with the bases they reach from the start. It is read here, where
 * the page and the server agree on it; what needs the database (an address
 * already taken, a base's name) is the server's to say.
 */
import { ceilingOf } from "./limits";
import { DelimitedReader, detectDelimiter } from "./csv";
import { AppError } from "./errors";
import type { Locale } from "./locales";
import { labelSchema } from "./names";
import type { Role } from "./rbac";
import { providedAddress } from "./sign-on-claims";

/** People one file may add. A longer file is refused, never cut short. */
export const PEOPLE_FILE_MAX = ceilingOf("people.file_rows");
export const PEOPLE_FILE_MAX_BYTES = ceilingOf("people.file_bytes");
/** Bases one person reaches from the start, as when one person is added. */
const PEOPLE_FILE_MAX_BASES = ceilingOf("people.file_bases");

/**
 * Why a line adds nobody. The first five are read off the file; the
 * others need the instance: an address an account has, one that would
 * make an administrator (`ADMIN_EMAILS`), a base no live base answers to, a name several bases share, an address outside the
 * domains invitations are limited to.
 */
export type PeopleFileProblem =
  | "invalid_email"
  | "invalid_name"
  | "twice"
  | "invalid_bases"
  | "too_many_bases"
  | "account_exists"
  | "administrator_address"
  | "unknown_base"
  | "ambiguous_base"
  | "domain_not_allowed";

type PeopleFileLine = {
  /** As a spreadsheet numbers it: the header is line 1. */
  line: number;
  email: string;
  displayName: string;
  /** Each base as written, a name or an id, and the role on it. */
  bases: { base: string; role: Role }[];
  problem: PeopleFileProblem | null;
};

/** What each language the app speaks calls the file's three columns. */
const HEADERS: Record<Locale, { email: string; name: string; bases: string }> =
  {
    en: { email: "email", name: "name", bases: "bases" },
    fr: { email: "email", name: "nom", bases: "bases" },
    de: { email: "e-mail", name: "name", bases: "basen" },
    es: { email: "correo", name: "nombre", bases: "bases" },
    pt: { email: "e-mail", name: "nome", bases: "bases" },
  };
const EMAIL_HEADERS = new Set(
  Object.values(HEADERS).map((words) => words.email),
);
const NAME_HEADERS = new Set([
  ...Object.values(HEADERS).map((words) => words.name),
  ...["displayname", "display name"],
]);
const BASES_HEADERS = new Set(
  Object.values(HEADERS).map((words) => words.bases),
);

function column(header: readonly string[], names: Set<string>): number {
  return header.findIndex((cell) => names.has(cell.trim().toLowerCase()));
}

type FileRole = Extract<Role, "owner" | "editor" | "commenter" | "viewer">;

/** The roles a file may give, as each language the app speaks writes them. */
const ROLE_NAMES: Record<Locale, Record<FileRole, readonly string[]>> = {
  en: {
    owner: ["owner"],
    editor: ["editor"],
    commenter: ["commenter"],
    viewer: ["viewer"],
  },
  fr: {
    owner: ["propriétaire", "proprietaire"],
    editor: ["éditeur", "editeur"],
    commenter: ["commentateur"],
    viewer: ["lecteur"],
  },
  de: {
    owner: ["eigentümer", "eigentuemer"],
    editor: ["bearbeiter"],
    commenter: ["kommentator"],
    viewer: ["betrachter"],
  },
  es: {
    owner: ["propietario"],
    editor: ["editor"],
    commenter: ["comentarista"],
    viewer: ["observador"],
  },
  pt: {
    owner: ["proprietário", "proprietario"],
    editor: ["editor"],
    commenter: ["comentador"],
    viewer: ["observador"],
  },
};
const ROLE_OF = new Map<string, FileRole>(
  Object.values(ROLE_NAMES).flatMap((roles) =>
    (Object.keys(roles) as FileRole[]).flatMap((role) =>
      roles[role].map((name): [string, FileRole] => [name, role]),
    ),
  ),
);

/**
 * `Sales:editor; Stock:viewer`. The role is the word after the last
 * colon, so a base's name may hold one; a name that holds a semicolon or
 * a bar is written as the base's id instead.
 */
function readBases(cell: string): PeopleFileLine["bases"] | null {
  const bases: PeopleFileLine["bases"] = [];
  for (const part of cell.split(/[;|]/)) {
    const written = part.trim();
    if (!written) continue;
    const colon = written.lastIndexOf(":");
    const base = written.slice(0, Math.max(colon, 0)).trim();
    const role = ROLE_OF.get(
      written
        .slice(colon + 1)
        .trim()
        .toLowerCase(),
    );
    if (!base || !role) return null;
    bases.push({ base, role });
  }
  return bases;
}

/**
 * The people of a file. Its first line names the columns: `email` and
 * `name`, and `bases` when people get roles. Comma, semicolon, or tab
 * separated, as a spreadsheet saves it. A file that cannot be read, has
 * no such columns, or names more than `PEOPLE_FILE_MAX` people is
 * refused whole; a line that cannot add its person says why.
 */
export function readPeopleFile(text: string): PeopleFileLine[] {
  if (text.length === 0 || text.length > PEOPLE_FILE_MAX_BYTES) {
    throw new AppError("invalid_csv");
  }
  const reader = new DelimitedReader({
    delimiter: detectDelimiter(text),
    maxCell: 2_000,
    maxCells: 20,
  });
  // Numbered as a spreadsheet shows them, before blank lines are left out.
  const records = [...reader.push(text), ...reader.end()]
    .map((cells, index) => ({ cells, line: index + 1 }))
    .filter(({ cells }) => cells.some((cell) => cell.trim() !== ""));
  const [first, ...body] = records;
  if (!first) throw new AppError("invalid_csv");
  const header = first.cells;
  const emailAt = column(header, EMAIL_HEADERS);
  const nameAt = column(header, NAME_HEADERS);
  const basesAt = column(header, BASES_HEADERS);
  if (emailAt === -1 || nameAt === -1) {
    throw new AppError("people_file_columns");
  }
  if (body.length === 0) throw new AppError("invalid_csv");
  if (body.length > PEOPLE_FILE_MAX) {
    throw new AppError("people_file_too_long");
  }

  const seen = new Set<string>();
  return body.map(({ cells, line }): PeopleFileLine => {
    const sent = (cells[emailAt] ?? "").trim();
    const address = providedAddress(sent);
    const email = address ?? sent;
    const displayName = (cells[nameAt] ?? "").trim();
    const bases = basesAt === -1 ? [] : readBases(cells[basesAt] ?? "");
    let problem: PeopleFileProblem | null = null;
    if (address === null) problem = "invalid_email";
    else if (!labelSchema.safeParse(displayName).success) {
      problem = "invalid_name";
    } else if (seen.has(email)) problem = "twice";
    else if (bases === null) problem = "invalid_bases";
    else if (bases.length > PEOPLE_FILE_MAX_BASES) problem = "too_many_bases";
    seen.add(email);
    return {
      line,
      email,
      displayName,
      bases: bases ?? [],
      problem,
    };
  });
}

/** A file to start from: the three columns, and each way to name a base. */
export const PEOPLE_FILE_SAMPLE = [
  "email,name,bases",
  "ada@example.org,Ada Lovelace,Sales:editor; Stock:viewer",
  "grace@example.org,Grace Hopper,",
  "",
].join("\r\n");
