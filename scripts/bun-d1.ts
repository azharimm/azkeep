/**
 * Bun-only SQLite adapter that exposes the subset of the Cloudflare D1 API used
 * by AzKeep. It powers local tests, `bun run dev` (via a Vite dev-only plugin),
 * and `bun run preview`. It is never imported by the production Worker bundle.
 */
import { Database } from 'bun:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

type SqlValue = string | number | null

interface D1Meta {
  duration: number
  size_after: number
  rows_read: number
  rows_written: number
  last_row_id: number
  changed_db: boolean
  changes: number
}

function toSqlValue(value: unknown): SqlValue {
  if (value === undefined || value === null) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number' || typeof value === 'string') return value
  if (value instanceof ArrayBuffer) return new TextDecoder().decode(value)
  if (ArrayBuffer.isView(value)) return new TextDecoder().decode(value)
  return String(value)
}

function emptyMeta(changes = 0, lastRowId = 0): D1Meta {
  return {
    duration: 0,
    size_after: 0,
    rows_read: 0,
    rows_written: changes,
    last_row_id: lastRowId,
    changed_db: changes > 0,
    changes,
  }
}

export interface BunSqliteDatabase extends D1Database {
  readonly sqlite: Database
  close(): void
}

class BunSqliteStatement {
  private readonly sqlite: Database
  private readonly sql: string
  private readonly params: SqlValue[]

  constructor(sqlite: Database, sql: string, params: SqlValue[] = []) {
    this.sqlite = sqlite
    this.sql = sql
    this.params = params
  }

  bind(...values: unknown[]) {
    return new BunSqliteStatement(this.sqlite, this.sql, values.map(toSqlValue))
  }

  async asBatchResult<T>() {
    return /^\s*(SELECT|WITH|PRAGMA)\b/i.test(this.sql) ? this.all<T>() : this.run<T>()
  }

  async first<T = unknown>(columnName?: string): Promise<T | null> {
    const stmt = this.sqlite.prepare(this.sql)
    const row = stmt.get(...this.params) as Record<string, unknown> | null
    if (!row) return null
    if (columnName) return (row[columnName] ?? null) as T | null
    return row as T
  }

  async run<T = unknown>() {
    const stmt = this.sqlite.prepare(this.sql)
    const result = stmt.run(...this.params)
    return {
      success: true,
      results: [] as T[],
      meta: emptyMeta(Number(result.changes), Number(result.lastInsertRowid)),
    }
  }

  async all<T = unknown>() {
    const stmt = this.sqlite.prepare(this.sql)
    const results = stmt.all(...this.params) as T[]
    return {
      success: true,
      results,
      meta: emptyMeta(0),
    }
  }

  async raw<T = unknown[]>(options?: { columnNames?: boolean }) {
    const stmt = this.sqlite.prepare(this.sql)
    const rows = stmt.values(...this.params) as T[]
    if (options?.columnNames) {
      const columns = this.sqlite.prepare(`SELECT * FROM (${this.sql}) LIMIT 0`)
      void columns
    }
    return rows
  }
}

class BunSqliteD1 {
  private readonly db: Database

  constructor(location: string) {
    this.db = new Database(location)
    this.db.exec('PRAGMA foreign_keys = ON;')
  }

  prepare(sql: string) {
    return new BunSqliteStatement(this.db, sql)
  }

  async batch<T = unknown>(statements: BunSqliteStatement[]) {
    const results: Array<{ success: boolean; results: T[]; meta: D1Meta }> = []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const statement of statements) {
        // D1 batch returns rows for SELECT/WITH/PRAGMA statements and write metadata otherwise.
        results.push(
          (await statement.asBatchResult<T>()) as {
            success: boolean
            results: T[]
            meta: D1Meta
          },
        )
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return results
  }

  async exec(sql: string) {
    this.db.exec(sql)
    return { count: 0, duration: 0 }
  }

  async dump() {
    return new ArrayBuffer(0)
  }

  get sqlite() {
    return this.db
  }

  close() {
    this.db.close()
  }
}

export function createBunSqliteD1(location = ':memory:'): BunSqliteDatabase {
  return new BunSqliteD1(location) as unknown as BunSqliteDatabase
}

/**
 * Applies every migration SQL file in order. For in-memory test databases this
 * runs once; for persistent preview/dev files it records applied filenames in
 * `_local_migrations` so ALTER TABLE migrations are not re-run.
 */
export function applyMigrations(
  db: BunSqliteDatabase,
  migrationsDir = path.resolve(import.meta.dir, '..', 'migrations'),
): string[] {
  const isPersistent = db.sqlite.filename !== ':memory:'
  const applied = new Set<string>()

  if (isPersistent) {
    db.sqlite.exec(
      'CREATE TABLE IF NOT EXISTS _local_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)',
    )
    const rows = db.sqlite.prepare('SELECT name FROM _local_migrations').all() as Array<{ name: string }>
    for (const row of rows) applied.add(row.name)
  }

  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
  const newlyApplied: string[] = []

  for (const file of files) {
    if (applied.has(file)) continue
    const sql = readFileSync(path.join(migrationsDir, file), 'utf8')
    db.sqlite.exec('BEGIN')
    try {
      db.sqlite.exec(sql)
      if (isPersistent) {
        db.sqlite
          .prepare('INSERT INTO _local_migrations (name, applied_at) VALUES (?, ?)')
          .run(file, new Date().toISOString())
      }
      db.sqlite.exec('COMMIT')
    } catch (error) {
      db.sqlite.exec('ROLLBACK')
      throw new Error(`Migration ${file} failed: ${String(error)}`, { cause: error })
    }
    newlyApplied.push(file)
  }

  return newlyApplied
}
