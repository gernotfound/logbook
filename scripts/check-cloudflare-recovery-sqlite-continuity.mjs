import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { inspectOfflineRecoverySqlitePair } from './check-cloudflare-recovery-sqlite-snapshot.mjs';

const MAX_TABLES = 128;
const MAX_ROWS = 1_000_000;
const MAX_BYTES = 512 * 1024 * 1024;

function fileWitness(path) {
  assert.ok(typeof path === 'string' && path.length > 0, 'offline SQLite path required');
  const filename = resolve(path);
  const stat = lstatSync(filename, { bigint: true });
  assert.ok(stat.isFile() && stat.nlink === 1n && stat.size > 0n,
    'an unaliased regular SQLite file is required');
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      lstatSync(filename + suffix);
      assert.fail('offline SQLite image must not have a journal sidecar');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return {
    filename, dev: stat.dev, ino: stat.ino, size: stat.size,
    mode: stat.mode, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs,
  };
}

function add(hash, type, value) {
  const bytes = value instanceof Uint8Array
    ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
    : Buffer.from(String(value), 'utf8');
  const size = Buffer.allocUnsafe(8);
  size.writeBigUInt64BE(BigInt(bytes.length));
  hash.update(type).update(size).update(bytes);
  return bytes.length;
}

function addValue(hash, value) {
  if (value === null) return add(hash, 'N', '');
  if (typeof value === 'string') return add(hash, 'T', value);
  if (typeof value === 'bigint') return add(hash, 'I', value.toString());
  if (typeof value === 'number' && Number.isFinite(value)) {
    const bytes = Buffer.allocUnsafe(8);
    bytes.writeDoubleBE(value);
    return add(hash, 'R', bytes);
  }
  if (value instanceof Uint8Array) return add(hash, 'B', value);
  assert.fail('unsupported SQLite value type');
}

function identifier(name) {
  assert.ok(typeof name === 'string' && name.length > 0, 'invalid SQLite identifier');
  return '"' + name.replaceAll('"', '""') + '"';
}

function contentsDigest(path) {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;');
    const digest = createHash('sha256');
    add(digest, 'V', 'TheLogBook:CF08:offline-full-contents:v1');
    const schema = db.prepare(
      'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name, tbl_name',
    ).all();
    const tables = schema.filter(row => row.type === 'table');
    assert.ok(tables.length > 0 && tables.length <= MAX_TABLES,
      'unsupported number of SQLite tables');
    for (const row of schema) {
      for (const field of ['type', 'name', 'tbl_name', 'sql']) {
        addValue(digest, row[field]);
      }
    }

    let totalRows = 0;
    let totalBytes = 0;
    for (const table of tables) {
      add(digest, 'D', table.name);
      const columns = db.prepare('PRAGMA table_xinfo(' + identifier(table.name) + ')')
        .all().filter(column => column.hidden !== 1);
      assert.ok(columns.length > 0 && columns.length <= 128,
        'unsupported SQLite table column count');
      for (const column of columns) {
        add(digest, 'C', column.name);
      }
      // node:sqlite decodes TEXT as UTF-8 with replacement characters.
      // Compare its original bytes instead: two distinct malformed TEXT values
      // must not hash equal after decoding to the same replacement string.
      const aliases = columns.map((_, index) => '__logbook_cf08_raw_' + index);
      assert.ok(aliases.every(alias => !columns.some(column => column.name === alias)),
        'SQLite column name collides with continuity inspector');
      const rawColumns = columns.map((column, index) => {
        const col = identifier(column.name);
        return "CASE WHEN typeof(" + col + ")='text' THEN CAST(" + col
          + ' AS BLOB) ELSE NULL END AS ' + identifier(aliases[index]);
      });
      const sql = 'SELECT ' + [
        ...columns.map(column => identifier(column.name)), ...rawColumns,
      ].join(', ') + ' FROM ' + identifier(table.name);
      const statement = db.prepare(sql);
      statement.setReadBigInts(true);
      const hashes = [];
      for (const row of statement.iterate()) {
        assert.ok(++totalRows <= MAX_ROWS, 'offline content comparison row limit exceeded');
        const rowDigest = createHash('sha256');
        add(rowDigest, 'V', 'TheLogBook:CF08:row:v1');
        for (const [index, column] of columns.entries()) {
          const value = row[column.name];
          if (typeof value === 'string') {
            assert.ok(row[aliases[index]] instanceof Uint8Array,
              'original SQLite TEXT bytes unavailable');
            totalBytes += add(rowDigest, 'T', row[aliases[index]]);
          } else {
            totalBytes += addValue(rowDigest, value);
          }
          assert.ok(totalBytes <= MAX_BYTES,
            'offline content comparison byte limit exceeded');
        }
        hashes.push(rowDigest.digest());
      }
      // Hash a multiset of typed, length-delimited rows. Sorting only the
      // row digests avoids plaintext SQLite temp-sort files on disk.
      hashes.sort(Buffer.compare);
      add(digest, 'Q', hashes.length.toString());
      for (const rowHash of hashes) add(digest, 'H', rowHash);
    }
    return digest.digest('hex');
  } finally {
    db.close();
  }
}

/**
 * Fail-closed comparison of two complete offline D1 pairs. Equality is only
 * evidence about these four local files; it says nothing about whether the
 * purported current pair was independently obtained after all writers stopped.
 * This never authorizes a Production restore or any former session/ACK.
 */
export function compareOfflineRecoverySqliteContinuity({
  checkpointApplicationPath, checkpointRecoveryPath,
  currentApplicationPath, currentRecoveryPath, expectedGeneration,
}) {
  const paths = [checkpointApplicationPath, checkpointRecoveryPath,
    currentApplicationPath, currentRecoveryPath];
  const before = paths.map(fileWitness);
  assert.equal(new Set(before.map(file => file.filename)).size, 4,
    'four distinct offline images are required');
  assert.equal(new Set(before.map(file => String(file.dev) + ':' + String(file.ino))).size, 4,
    'offline images must not alias the same inode');

  for (const [applicationPath, recoveryPath] of [
    paths.slice(0, 2), paths.slice(2, 4),
  ]) {
    inspectOfflineRecoverySqlitePair({ applicationPath, recoveryPath, expectedGeneration });
  }
  const fingerprints = paths.map(contentsDigest);
  // Even an unexpected refusal must not report row contents, account IDs,
  // plaintext or ciphertext in the CLI output.
  assert.equal(fingerprints[0], fingerprints[2],
    'application D1 contents differ between checkpoint and purported current image');
  assert.equal(fingerprints[1], fingerprints[3],
    'Recovery D1 contents differ between checkpoint and purported current image');
  assert.deepEqual(paths.map(fileWitness), before,
    'offline SQLite input changed or was replaced during verification');
  return {
    result: 'offline-two-pair-content-equivalence-only',
    operationalReadiness: 'not-attested',
    limitations: [
      'independent-provenance-of-current-images',
      'verified-all-writer-quiescence-and-in-flight-operations',
      'cross-D1-snapshot-atomicity',
      'external-history-and-key-custody',
      'production-restoration-authorization',
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [checkpointApplicationPath, checkpointRecoveryPath,
      currentApplicationPath, currentRecoveryPath, ...extra] = process.argv.slice(2);
    assert.ok(extra.length === 0, 'four offline SQLite paths required');
    const result = compareOfflineRecoverySqliteContinuity({
      checkpointApplicationPath, checkpointRecoveryPath,
      currentApplicationPath, currentRecoveryPath,
      expectedGeneration: process.env.LOGBOOK_EXPECTED_RECOVERY_GENERATION,
    });
    console.log(JSON.stringify(result));
  } catch {
    console.error('Recovery D1 continuity cannot be proven from offline files: STOP; no restore authorized');
    process.exitCode = 1;
  }
}
