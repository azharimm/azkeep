import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { applyMigrations, createBunSqliteD1 } from '../../scripts/bun-d1'

describe('F14 local migration recovery', () => {
  test('a failed migration rolls back and can be retried after fixing without losing data', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'azkeep-migrations-'))
    const dbPath = path.join(dir, 'preview.sqlite')
    const migrationsDir = path.join(dir, 'migrations')
    try {
      // mkdir migrations separately from the db file living in the same temp dir
      mkdirSync(migrationsDir, { recursive: true })
      writeFileSync(
        path.join(migrationsDir, '0001_initial.sql'),
        'CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL);',
      )
      const db = createBunSqliteD1(dbPath)
      try {
        expect(applyMigrations(db, migrationsDir)).toEqual(['0001_initial.sql'])
        db.sqlite.prepare('INSERT INTO notes (id, body) VALUES (?, ?)').run('n1', 'keep me')
        writeFileSync(
          path.join(migrationsDir, '0002_extra.sql'),
          'CREATE TABLE extra (id TEXT PRIMARY KEY); INSERT INTO does_not_exist VALUES (1);',
        )

        expect(() => applyMigrations(db, migrationsDir)).toThrow(/Migration 0002_extra\.sql failed/)
        const tablesAfterFailure = db.sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all()
          .map((row) => (row as { name: string }).name)
        // The partial CREATE TABLE inside the failed migration was rolled back.
        expect(tablesAfterFailure).not.toContain('extra')
        const applied = db.sqlite.prepare('SELECT name FROM _local_migrations ORDER BY name').all()
        expect(applied).toEqual([{ name: '0001_initial.sql' }])
        expect(db.sqlite.prepare('SELECT body FROM notes WHERE id = ?').get('n1')).toEqual({
          body: 'keep me',
        })

        // Fix the migration file and retry: only the failed file runs, existing data stays.
        writeFileSync(
          path.join(migrationsDir, '0002_extra.sql'),
          'CREATE TABLE extra (id TEXT PRIMARY KEY);',
        )
        expect(applyMigrations(db, migrationsDir)).toEqual(['0002_extra.sql'])
        expect(
          db.sqlite
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'extra'")
            .get(),
        ).toEqual({ name: 'extra' })
        expect(db.sqlite.prepare('SELECT COUNT(*) AS c FROM notes').get()).toEqual({ c: 1 })
        expect(applyMigrations(db, migrationsDir)).toEqual([])
      } finally {
        db.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
