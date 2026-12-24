import { describe, expect, it } from 'vitest';
import { parse, initializeSealedLocal, copyDeviceStorage, stubConcurrentStorage } from './deviceBackupSnapshotFixture';
import { collectDeviceBackupSnapshot } from '../../../src/lib/db/deviceBackupSnapshot';
import { createBackup } from '../../../src/lib/backup';
import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { SEALED_LOCAL_PREFIX } from '../../../src/lib/sync/secureArchiveCipher';
import { readDeviceValueStrict, writeDeviceValue } from '../../../src/lib/sync/deviceStorage';

describe('Backup: encrypted witness inventory and concurrent local storage', () => {
it('exports only allowlisted recovery device data and excludes account-deletion receipts', async () => {
    const data = parse({ profile: { height: '171' } });
    await initializeSealedLocal(data);
    const deviceRecords = [
        ['workout', '{"id":"w1"}'],
        ['draft:measurement:2026-10-04', '{"weight":"80"}'],
        ['history-editor-context', '{"version":1,"editorId":"e1"}'],
        ['draft:measurement:writer:' + 'a'.repeat(32), '{"__draftWriter":1}'],
    ];
    for (const [name, value] of deviceRecords) writeDeviceValue(name, value, 'guest');
    expect(localStorage.getItem('logbook:v2:guest:workout')).toBeNull();
    expect(localStorage.getItem('logbook:v2:guest:sealed:workout')?.startsWith(SEALED_LOCAL_PREFIX)).toBe(true);

    localStorage.setItem('logbook:v2:guest:draft-unknown', '{"bad":true}');
    localStorage.setItem('logbook:v2:user:b:workout', '{"id":"foreign"}');
    localStorage.setItem('logbook:v2:guest:account-deletion', '{"receiptToken":"super-secret-receipt"}');
    localStorage.setItem('logbook:v2:guest:storage_marker', '{"timestamp":1}');

    const backup = await collectDeviceBackupSnapshot(data);
    expect(backup.recovery.device).toEqual({
        workout: '{"id":"w1"}',
        'draft:measurement:2026-10-04': '{"weight":"80"}',
        'history-editor-context': '{"version":1,"editorId":"e1"}',
        ['draft:measurement:writer:' + 'a'.repeat(32)]: '{"__draftWriter":1}',
    });
    expect(JSON.stringify(backup.recovery)).not.toContain('super-secret-receipt');
    expect(backup.recovery.device).not.toHaveProperty('account-deletion');
    expect(backup.recovery.device).not.toHaveProperty('storage_marker');
});


it('aborts instead of exporting a stale value if another tab changes a witness during backup', async () => {
    const name = 'draft:dated-intent:' + 'a'.repeat(32);
    const key = 'logbook:v2:guest:sealed:' + name;
    await initializeSealedLocal(parse({}));
    writeDeviceValue(name, '{"weight":"75"}', 'guest');
    const values = copyDeviceStorage();
    let changed = false;
    stubConcurrentStorage(values, {
        getItem: (readKey: string) => {
            const value = values.get(readKey) ?? null;
            if (readKey === key && !changed) {
                changed = true;
                // Simulate another tab's valid AEAD update between the two reads.
                writeDeviceValue(name, '{"weight":"76"}', 'guest');
            }
            return value;
        },
    });
    await expect(collectDeviceBackupSnapshot(parse({})))
        .rejects.toThrow('I valori di recupero sono cambiati');
    expect(changed).toBe(true);
    expect(values.get(key)?.startsWith(SEALED_LOCAL_PREFIX)).toBe(true);
    expect(readDeviceValueStrict(name, 'guest')).toBe('{"weight":"76"}');
});


it('aborts instead of omitting a newly added independent witness mid-export', async () => {
    const firstName = 'draft:buffered-intent:' + 'a'.repeat(32);
    const secondName = 'draft:buffered-intent:' + 'b'.repeat(32);
    const first = 'logbook:v2:guest:sealed:' + firstName;
    const second = 'logbook:v2:guest:sealed:' + secondName;
    await initializeSealedLocal(parse({}));
    writeDeviceValue(firstName, '{"value":"editor A"}', 'guest');
    const values = copyDeviceStorage();
    let added = false;
    stubConcurrentStorage(values, {
        getItem: (readKey: string) => {
            const value = values.get(readKey) ?? null;
            if (readKey === first && !added) {
                added = true;
                writeDeviceValue(secondName, '{"value":"editor B"}', 'guest');
            }
            return value;
        },
    });
    await expect(collectDeviceBackupSnapshot(parse({})))
        .rejects.toThrow('Le copie di recupero sono cambiate');
    expect(added).toBe(true);
    expect(values.get(first)?.startsWith(SEALED_LOCAL_PREFIX)).toBe(true);
    expect(values.get(second)?.startsWith(SEALED_LOCAL_PREFIX)).toBe(true);
    expect(readDeviceValueStrict(secondName, 'guest')).toBe('{"value":"editor B"}');
});


it('aborts if a witness disappears during collection instead of reporting a complete device backup', async () => {
    const name = 'draft:measurement:writer:' + 'e'.repeat(32);
    const key = 'logbook:v2:guest:sealed:' + name;
    await initializeSealedLocal(parse({}));
    writeDeviceValue(name, '{"sequence":1}', 'guest');
    const values = copyDeviceStorage();
    let removed = false;
    stubConcurrentStorage(values, {
        getItem: (readKey: string) => {
            const value = values.get(readKey) ?? null;
            if (readKey === key && !removed) {
                removed = true;
                values.delete(key);
            }
            return value;
        },
    });
    await expect(collectDeviceBackupSnapshot(parse({})))
        .rejects.toThrow('Le copie di recupero sono cambiate');
    expect(removed).toBe(true);
    expect(values.has(key)).toBe(false);
});



it('rejects duplicate index observations rather than exporting only one of two physical witnesses', async () => {
    const firstName = 'draft:measurement:writer:' + 'a'.repeat(32);
    const secondName = 'draft:measurement:writer:' + 'b'.repeat(32);
    const a = 'logbook:v2:guest:sealed:' + firstName;
    await createAndMigrateVault('guest');
    writeDeviceValue(firstName, '{"__draftWriter":1,"sequence":1}', 'guest');
    writeDeviceValue(secondName, '{"__draftWriter":1,"sequence":2}', 'guest');
    const values = copyDeviceStorage();
    let shifting = true;
    stubConcurrentStorage(values, {
        // A key shifting between index observations may be returned twice,
        // even though two distinct physical recovery records still exist.
        key: (index: number) => shifting ? a : [...values.keys()][index] ?? null,
    });

    await expect(collectDeviceBackupSnapshot(parse({})))
        .rejects.toThrow('Le copie di recupero sono cambiate durante il backup');
    expect(values.size).toBeGreaterThanOrEqual(3);

    shifting = false;
    const backup = await collectDeviceBackupSnapshot(parse({}));
    expect(Object.keys(backup.recovery.device)).toEqual([firstName, secondName]);
});


it('retains a crash-only draft witness in an explicit partial backup without installing it', async () => {
    const source = '{"__draftWriter":1,"sequence":1}';
    const key = 'draft:measurement:writer:' + 'f'.repeat(32);
    await createAndMigrateVault('guest');
    writeDeviceValue(key, source, 'guest');
    const witness = 'logbook:v2:guest:sealed:' + key;
    const values = copyDeviceStorage();
    const ciphertext = values.get(witness);
    expect(ciphertext?.startsWith(SEALED_LOCAL_PREFIX)).toBe(true);
    values.set('logbook:v2:user:b:workout', '{"id":"foreign"}');
    values.set('logbook:v2:guest:account-deletion', '{"secret":"do-not-export"}');
    stubConcurrentStorage(values);

    const backup = await collectDeviceBackupSnapshot(parse({}));
    expect(backup.coverage.scope).toBe('device');
    expect(backup.recovery.envelope).toBeUndefined();
    expect(backup.recovery.device).toEqual({ [key]: source });
    expect(values.get(witness)).toBe(ciphertext);
    const exported = createBackup(backup.data, 'guest', backup.coverage, backup.recovery);
    expect((exported.recovery as { device: Record<string, string> }).device[key]).toBe(source);
    expect(JSON.stringify(exported)).not.toContain('do-not-export');
    expect(JSON.stringify(exported)).not.toContain('foreign');
});
});
