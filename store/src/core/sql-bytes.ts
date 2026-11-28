// What crosses the store as text and is kept as bytes. `Sql` binds only text and numbers, so each converts in the statement.

/** A hyphenated UUID, such as a batch's ID, bound as `param`, as the 16 bytes it's kept as. */
export const uuidBytes = (param: string) => `unhex(${param}, '-')`;

/** Bytes kept for a hash or an ID, as the lowercase hex that leaves the store. `hex` makes a missing one '', so it's NULL again. */
export const hexOrNull = (column: string) => `NULLIF(lower(hex(${column})), '')`;
