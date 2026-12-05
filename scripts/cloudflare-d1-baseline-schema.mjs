import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const BASE = new URL('../cloudflare/', import.meta.url);
const MIGRATION_NAME = /^[0-9]{4}_[a-z0-9_]+\.sql$/;

// GLOB treats the underscore in SQLite's reserved prefix literally.
export const D1_SCHEMA_OBJECTS_SQL = `SELECT type, name, tbl_name AS tableName, sql
  FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'
    AND name NOT IN ('_cf_KV', 'd1_migrations')
  ORDER BY type, name`;

export function loadExpectedD1Schema(path) {
  const db = new DatabaseSync(':memory:');
  try {
    const directory = new URL(path, BASE);
    const files = readdirSync(directory)
      .filter(name => MIGRATION_NAME.test(name)).sort();
    assert.ok(files.length >= 5, 'missing local migration manifest');
    assert.deepEqual(files.map(name => name.slice(0, 4)),
      Array.from({ length: files.length }, (_, i) => String(i + 1).padStart(4, '0')),
    'noncontiguous local migration sequence');
    for (const name of files) db.exec(readFileSync(new URL(name, directory), 'utf8'));
    return { schema: db.prepare(D1_SCHEMA_OBJECTS_SQL).all(), migrations: files };
  } finally { db.close(); }
}
