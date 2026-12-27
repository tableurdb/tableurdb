import { AppError } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { undoneAtCommit, writeError } from "./write-errors.js";

const failure = (fields: Record<string, unknown>) =>
  Object.assign(
    new Error(typeof fields.message === "string" ? fields.message : "failed"),
    fields,
  );

describe("writeError", () => {
  it("names what PostgreSQL refused, and the column or rule", () => {
    expect(
      writeError("postgres", failure({ code: "23502", column: "label" })),
    ).toMatchObject({ code: "source_value_required", detail: "label" });
    expect(
      writeError(
        "postgres",
        failure({ code: "23505", constraint: "ledger_label_key" }),
      ),
    ).toMatchObject({
      code: "source_value_duplicate",
      detail: "ledger_label_key",
    });
    // A referenced row: 23503, or 23001 for a RESTRICT key on PostgreSQL 18.
    for (const code of ["23503", "23001"]) {
      expect(
        writeError("postgres", failure({ code, constraint: "orders_fk" })),
      ).toMatchObject({ code: "source_value_reference", detail: "orders_fk" });
    }
    expect(writeError("postgres", failure({ code: "22P02" }))?.code).toBe(
      "source_value_invalid",
    );
    expect(writeError("postgres", failure({ code: "55P03" }))?.code).toBe(
      "source_row_busy",
    );
    expect(
      writeError(
        "postgres",
        failure({ code: "P0001", message: "Invoice\n  is closed" }),
      ),
    ).toMatchObject({
      code: "source_write_refused",
      detail: "Invoice is closed",
    });
    expect(writeError("postgres", failure({ code: "08006" }))).toBeUndefined();
  });

  it("reads MySQL's error numbers and the column its message quotes", () => {
    expect(
      writeError(
        "mysql",
        failure({
          errno: 1406,
          message: "Data too long for column 'note' at row 1",
        }),
      ),
    ).toMatchObject({ code: "source_value_too_long", detail: "note" });
    expect(writeError("mariadb", failure({ errno: 1452 }))?.code).toBe(
      "source_value_reference",
    );
    expect(writeError("mysql", failure({ errno: 1142 }))?.code).toBe(
      "source_write_denied",
    );
    expect(writeError("mysql", failure({ errno: 2013 }))).toBeUndefined();
    expect(
      writeError(
        "mysql",
        failure({
          errno: 1364,
          message: "Field 'name' doesn't have a default value",
        }),
      ),
    ).toMatchObject({ code: "source_value_required", detail: "name" });
  });

  it("names the rule a value broke, on MySQL and on MariaDB", () => {
    for (const [engine, errno, message] of [
      ["mysql", 3819, "Check constraint 'stock_positive' is violated."],
      ["mariadb", 4025, "CONSTRAINT `stock_positive` failed for `erp`.`goods`"],
    ] as const) {
      expect(writeError(engine, failure({ errno, message }))).toMatchObject({
        code: "source_value_check",
        detail: "stock_positive",
      });
    }
  });

  it("says that MySQL's column cannot hold the characters given", () => {
    for (const errno of [3854, 3988]) {
      expect(
        writeError(
          "mysql",
          failure({
            errno,
            message:
              "Conversion from collation utf8mb4_0900_ai_ci into latin1_swedish_ci impossible for parameter",
          }),
        )?.code,
      ).toBe("source_value_invalid");
    }
  });

  it("reads Oracle's error numbers and the names its messages quote", () => {
    const ora = (errorNum: number, message: string) =>
      writeError("oracle", failure({ errorNum, message }));
    expect(
      ora(1407, 'ORA-01407: cannot update ("ERP"."LEDGER"."LABEL") to NULL'),
    ).toMatchObject({ code: "source_value_required", detail: "LABEL" });
    expect(
      ora(1, "ORA-00001: unique constraint (ERP.LEDGER_LABEL_UK) violated"),
    ).toMatchObject({
      code: "source_value_duplicate",
      detail: "LEDGER_LABEL_UK",
    });
    expect(
      ora(
        12899,
        'ORA-12899: value too large for column "ERP"."LEDGER"."NOTE" (actual: 8, maximum: 5)',
      ),
    ).toMatchObject({ code: "source_value_too_long", detail: "NOTE" });
    expect(ora(2291, "ORA-02291: integrity constraint")?.code).toBe(
      "source_value_reference",
    );
    expect(
      ora(41900, 'ORA-41900: missing UPDATE privilege on "ERP"."LEDGER"')?.code,
    ).toBe("source_write_denied");
    expect(ora(1438, "ORA-01438: value larger than precision")?.code).toBe(
      "source_value_invalid",
    );
    expect(
      ora(20001, "ORA-20001: Invoice is closed\nORA-06512: at line 3"),
    ).toMatchObject({
      code: "source_write_refused",
      detail: "Invoice is closed",
    });
    expect(ora(3113, "ORA-03113: end-of-file on channel")).toBeUndefined();
  });

  it("tells SQL Server's foreign keys from its checks, and its own raised errors", () => {
    expect(
      writeError(
        "sqlserver",
        failure({
          number: 547,
          message:
            'The UPDATE statement conflicted with the FOREIGN KEY constraint "FK_team".',
        }),
      )?.code,
    ).toBe("source_value_reference");
    expect(
      writeError(
        "sqlserver",
        failure({
          number: 547,
          message:
            'The UPDATE statement conflicted with the CHECK constraint "CK_qty".',
        }),
      ),
    ).toMatchObject({ code: "source_value_check", detail: "CK_qty" });
    expect(
      writeError("sqlserver", failure({ number: 50001, message: "Closed" })),
    ).toMatchObject({ code: "source_write_refused", detail: "Closed" });
  });

  it("says which right SQL Server's account lacks to make a schema or a table", () => {
    // CREATE SCHEMA refused: 15247, then 2759, "failed due to previous errors".
    for (const refused of [
      new AggregateError([
        failure({
          number: 15247,
          message: "User does not have permission to perform this action.",
        }),
        failure({ number: 2759, message: "CREATE SCHEMA failed." }),
      ]),
      failure({
        number: 262,
        message: "CREATE TABLE permission denied in database 'erp'.",
      }),
    ]) {
      expect(writeError("sqlserver", refused)?.code).toBe(
        "source_write_denied",
      );
    }
  });

  it("reads the first of the errors tedious gathers", () => {
    // A refused statement, then 3621: "The statement has been terminated."
    const gathered = new AggregateError([
      failure({
        number: 515,
        message:
          "Cannot insert the value NULL into column 'name', table 'erp.dbo.customers'; column does not allow nulls. INSERT fails.",
      }),
      failure({ number: 3621, message: "The statement has been terminated." }),
    ]);
    expect(writeError("sqlserver", gathered)).toMatchObject({
      code: "source_value_required",
      detail: "name",
    });
  });

  it("keeps an error people may already read", () => {
    const known = new AppError("source_conflict");
    expect(writeError("postgres", known)).toBe(known);
  });
});

describe("undoneAtCommit", () => {
  it("knows a refusal the database answered from a link lost on the way", () => {
    // A deferred key or trigger, two transactions that cannot both stand.
    for (const code of ["23503", "P0001", "40001"]) {
      expect(undoneAtCommit("postgres", failure({ code }))).toBe(true);
    }
    for (const code of ["40003", "08006", "57P01", "ECONNRESET", undefined]) {
      expect(undoneAtCommit("postgres", failure({ code }))).toBe(false);
    }
    expect(undoneAtCommit("oracle", failure({ errorNum: 2091 }))).toBe(true);
    for (const errorNum of [3113, 25405]) {
      expect(undoneAtCommit("oracle", failure({ errorNum }))).toBe(false);
    }
  });

  it("names the rule Oracle asked as it committed", () => {
    expect(
      writeError(
        "oracle",
        failure({
          errorNum: 2091,
          message:
            "ORA-02091: transaction rolled back\nORA-00001: unique constraint (ERP.LEDGER_LABEL_UK) violated",
        }),
      ),
    ).toMatchObject({
      code: "source_value_duplicate",
      detail: "LEDGER_LABEL_UK",
    });
  });
});
