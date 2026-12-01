/** Tests only: enough of a Durable Object's SqlStorage, over Node's SQLite. */
import { DatabaseSync } from "node:sqlite"

export function fakeSql(db = new DatabaseSync(":memory:")) {
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query)
      const params = bindings as (string | number | null)[]
      if (stmt.columns().length > 0) {
        const rows = stmt.all(...params)
        return { toArray: () => rows }
      }
      stmt.run(...params)
      return { toArray: () => [] }
    },
  } as unknown as SqlStorage
}
