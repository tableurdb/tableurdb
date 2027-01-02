import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import { ceilingOf } from "./limits";
import {
  PEOPLE_FILE_MAX,
  PEOPLE_FILE_MAX_BYTES,
  PEOPLE_FILE_SAMPLE,
  readPeopleFile,
} from "./people-file";

const PEOPLE_FILE_MAX_BASES = ceilingOf("people.file_bases");

function code(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof AppError ? error.code : "thrown";
  }
}

describe("a file of people", () => {
  it("reads each person, and the bases they reach with their role", () => {
    expect(
      readPeopleFile(
        [
          "Email,Name,Bases",
          "Ada@Example.org,Ada Lovelace,Sales:editor; Stock:viewer",
          "grace@example.org,Grace Hopper,",
          'alan@example.org,Alan Turing,"Plans: 2027:owner|0b6f0c1e-6d5c-4f0e-9c59-6b1d2f3a4b5c:commenter"',
        ].join("\r\n"),
      ),
    ).toEqual([
      {
        line: 2,
        email: "ada@example.org",
        displayName: "Ada Lovelace",
        bases: [
          { base: "Sales", role: "editor" },
          { base: "Stock", role: "viewer" },
        ],
        problem: null,
      },
      {
        line: 3,
        email: "grace@example.org",
        displayName: "Grace Hopper",
        bases: [],
        problem: null,
      },
      {
        line: 4,
        email: "alan@example.org",
        displayName: "Alan Turing",
        bases: [
          { base: "Plans: 2027", role: "owner" },
          { base: "0b6f0c1e-6d5c-4f0e-9c59-6b1d2f3a4b5c", role: "commenter" },
        ],
        problem: null,
      },
    ]);
  });

  it("reads a file a spreadsheet saved with semicolons, columns in any order, blank lines left out", () => {
    expect(
      readPeopleFile(
        '\ufeffnom;e-mail;bases\n;;\nAda;ada@example.org;"Sales:Éditeur;Stock:lecteur"\n',
      ),
    ).toEqual([
      {
        line: 3,
        email: "ada@example.org",
        displayName: "Ada",
        bases: [
          { base: "Sales", role: "editor" },
          { base: "Stock", role: "viewer" },
        ],
        problem: null,
      },
    ]);
  });

  it("offers a sample that reads without a problem", () => {
    const lines = readPeopleFile(PEOPLE_FILE_SAMPLE);
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.problem === null)).toBe(true);
  });

  it("says why a line adds nobody, and keeps reading", () => {
    const lines = readPeopleFile(
      [
        "email,name,bases",
        "not an address,Ada,",
        "ada@example.org,,",
        "grace@example.org,Grace,Sales",
        "alan@example.org,Alan,Sales:admin",
        "grace@example.org,Grace again,",
        "edsger@example.org,Edsger,Sales:viewer",
      ].join("\n"),
    );
    expect(lines.map((line) => line.problem)).toEqual([
      "invalid_email",
      "invalid_name",
      "invalid_bases",
      "invalid_bases",
      "twice",
      null,
    ]);
  });

  it("refuses a file without its columns, an empty one, and one too long", () => {
    expect(code(() => readPeopleFile(""))).toBe("invalid_csv");
    expect(code(() => readPeopleFile("email,name\n"))).toBe("invalid_csv");
    expect(code(() => readPeopleFile("address,name\na@example.org,A"))).toBe(
      "people_file_columns",
    );
    const people = Array.from(
      { length: PEOPLE_FILE_MAX + 1 },
      (_, index) => `p${String(index)}@example.org,Person ${String(index)}`,
    );
    expect(
      code(() => readPeopleFile(["email,name", ...people].join("\n"))),
    ).toBe("people_file_too_long");
    expect(
      readPeopleFile(["email,name", ...people.slice(1)].join("\n")),
    ).toHaveLength(PEOPLE_FILE_MAX);
  });
});

describe("a file of people, at its edges", () => {
  const one = (text: string) => readPeopleFile(text)[0];

  it("finds its columns by any of their names, whatever their case and spaces", () => {
    for (const header of [
      " EMAIL , Name ",
      "e-mail,nom",
      "Email,displayname",
      "email,Display Name",
    ]) {
      expect(one(`${header}\nada@example.org,Ada`), header).toMatchObject({
        email: "ada@example.org",
        displayName: "Ada",
        problem: null,
      });
    }
    expect(code(() => readPeopleFile("email\nada@example.org"))).toBe(
      "people_file_columns",
    );
  });

  it("reads an address in lower case and a name, each without its spaces", () => {
    expect(one("email,name\n  Ada@Example.ORG  ,  Ada L.  ")).toMatchObject({
      email: "ada@example.org",
      displayName: "Ada L.",
      problem: null,
    });
  });

  it("reads the columns and the roles in German, Spanish, and Portuguese", () => {
    const roles = ["owner", "editor", "commenter", "viewer"];
    for (const [header, words] of [
      [
        "email,name,basen",
        ["Eigentümer", "Bearbeiter", "Kommentator", "Betrachter"],
      ],
      [
        "correo,nombre,bases",
        ["propietario", "editor", "comentarista", "observador"],
      ],
      [
        "e-mail,nome,bases",
        ["proprietário", "editor", "comentador", "observador"],
      ],
    ] as const) {
      const cell = words.map((word) => `Sales:${word}`).join(";");
      expect(
        one(`${header}\nada@example.org,Ada,"${cell}"`)?.bases.map(
          ({ role }) => role,
        ),
        header,
      ).toEqual(roles);
    }
    expect(
      one("email,name,bases\nada@example.org,Ada,Sales:jefe")?.problem,
    ).toBe("invalid_bases");
  });

  it("reads each role in English or French, a base's name holding a colon, and spaces around both", () => {
    const bases = (cell: string) =>
      one(`email,name,bases\nada@example.org,Ada,"${cell}"`)?.bases;
    expect(
      bases(
        "A:propriétaire; B:proprietaire; C:éditeur; D:editeur; E:commentateur; F:lecteur",
      ),
    ).toEqual([
      { base: "A", role: "owner" },
      { base: "B", role: "owner" },
      { base: "C", role: "editor" },
      { base: "D", role: "editor" },
      { base: "E", role: "commenter" },
      { base: "F", role: "viewer" },
    ]);
    expect(bases(" Q1: Sales : Editor | Stock:OWNER ;  ")).toEqual([
      { base: "Q1: Sales", role: "editor" },
      { base: "Stock", role: "owner" },
    ]);
    expect(one("email,name,bases\nada@example.org,Ada,Sales")?.problem).toBe(
      "invalid_bases",
    );
    // Without the column, nobody gets a base.
    expect(one("email,name\nada@example.org,Ada")?.bases).toEqual([]);
    expect(
      one("email,bases,name\nada@example.org,Sales:viewer,Ada"),
    ).toMatchObject({
      displayName: "Ada",
      bases: [{ base: "Sales", role: "viewer" }],
      problem: null,
    });
    // A line whose bases cannot be read names none.
    expect(one("email,name,bases\nada@example.org,Ada,Sales")?.bases).toEqual(
      [],
    );
  });

  it("reads a line shorter than its header as empty cells, and leaves out a line of spaces", () => {
    expect(
      readPeopleFile(
        "email,name,bases\n  ,  , \nada@example.org\ngrace@example.org,Grace",
      ),
    ).toEqual([
      {
        line: 3,
        email: "ada@example.org",
        displayName: "",
        bases: [],
        problem: "invalid_name",
      },
      {
        line: 4,
        email: "grace@example.org",
        displayName: "Grace",
        bases: [],
        problem: null,
      },
    ]);
    expect(one("name,email\nAda")).toMatchObject({
      email: "",
      problem: "invalid_email",
    });
  });

  it("refuses an address that is none as it is written", () => {
    const [folded, plain] = readPeopleFile(
      "email,name\n\u212aate@example.org,Kate\n Kate@Example.org ,Kate",
    );
    expect(folded?.problem).toBe("invalid_email");
    expect(plain).toMatchObject({ email: "kate@example.org", problem: null });
  });

  it("gives a person as many bases as a line may name, and refuses one more", () => {
    const named = (count: number) =>
      Array.from(
        { length: count },
        (_, index) => `B${String(index)}:viewer`,
      ).join("; ");
    expect(
      one(
        `email,name,bases\nada@example.org,Ada,"${named(PEOPLE_FILE_MAX_BASES)}"`,
      )?.problem,
    ).toBeNull();
    expect(
      one(
        `email,name,bases\nada@example.org,Ada,"${named(PEOPLE_FILE_MAX_BASES + 1)}"`,
      )?.problem,
    ).toBe("too_many_bases");
  });

  it("reads a file of its most bytes, and refuses one past them", () => {
    const file = "email,name\nada@example.org,Ada\n";
    const at = file + "\n".repeat(PEOPLE_FILE_MAX_BYTES - file.length);
    expect(readPeopleFile(at)).toHaveLength(1);
    expect(code(() => readPeopleFile(`${at}\n`))).toBe("invalid_csv");
    expect(code(() => readPeopleFile("\n\n"))).toBe("invalid_csv");
  });
});
