import { DatabaseSync } from 'node:sqlite'
import type { DatabasePort } from '../../src/foundation/ports'

function normalizeRow(row: unknown): Record<string, unknown> {
  if (!row || typeof row !== 'object') return {}
  return { ...(row as Record<string, unknown>) }
}

/** DatabasePort backed by Node's built-in SQLite for realistic cache tests. */
export class NodeSqliteDb implements DatabasePort {
  private readonly db: DatabaseSync
  closed = false

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path)
  }

  async queryAsync(
    sql: string,
    params: unknown[] = [],
  ): Promise<Record<string, unknown>[] | false | undefined> {
    const trimmed = sql.trim()
    // Schema setup may contain multiple statements.
    if (!/^(select|pragma)\b/i.test(trimmed) && /;\s*\S/.test(trimmed)) {
      this.db.exec(sql)
      return undefined
    }
    const statement = this.db.prepare(sql)
    if (/^(select|pragma)\b/i.test(trimmed)) {
      return (statement.all(...(params as never[])) as unknown[]).map(normalizeRow)
    }
    statement.run(...(params as never[]))
    return undefined
  }

  async valueQueryAsync(sql: string, params: unknown[] = []): Promise<unknown> {
    const row = this.db.prepare(sql).get(...(params as never[])) as Record<string, unknown> | undefined
    if (!row) return false
    return Object.values(row)[0]
  }

  async closeDatabase(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }
}
