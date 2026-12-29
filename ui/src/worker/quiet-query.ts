import { queryDatabase } from "pgstencil/postgres";

/** Asks Postgres, with only its own code for what went wrong, since its message can quote the row, and every error is logged. */
export const quietQuery =
  (url: string, about: string) =>
  async <T extends object>(text: string, values: unknown[] = []): Promise<T[]> => {
    try {
      return await queryDatabase<T>(url, text, values);
    } catch (error) {
      const { code } = (error ?? {}) as { code?: unknown };
      throw new Error(`Postgres couldn't be asked about ${about}: ${typeof code === "string" && /^\w{1,20}$/.test(code) ? code : "unknown"}`);
    }
  };
