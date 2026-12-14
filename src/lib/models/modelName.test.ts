import { describe, expect, it } from "vitest";
import { pool } from "@/lib/db/pool";
import { MODEL_PUBLIC_NAME_SQL } from "./modelName";

describe("MODEL_PUBLIC_NAME_SQL", () => {
  it("is the model's studio name, or their first name when they have none", async () => {
    const result = await pool.query<{ shown: string }>(
      `SELECT ${MODEL_PUBLIC_NAME_SQL} AS shown
       FROM (VALUES (1, 'Jane Doe', 'Savannah'), (2, 'John Smith', NULL), (3, 'Cher', NULL)) AS m(n, name, public_name)
       ORDER BY n`,
    );
    expect(result.rows.map((row) => row.shown)).toEqual(["Savannah", "John", "Cher"]);
  });
});
