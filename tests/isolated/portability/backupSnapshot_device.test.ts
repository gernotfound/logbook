import { describe, expect, it } from 'vitest';
import { parse, initializeSealedLocal } from './deviceBackupSnapshotFixture';
import { get } from 'idb-keyval';

import { readLocal } from '../../../src/lib/sync/localRepository';
import { LocalVaultLockedError, lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { SEALED_LOCAL_PREFIX } from '../../../src/lib/sync/secureArchiveCipher';

describe('Backup: device-only recovery', () => {

it('persists a backup fixture as AEAD ciphertext and rejects access after vault lock', async () => {
    const data = parse({ profile: { height: '171' } });
    await initializeSealedLocal(data);
    const raw = await get<unknown>('logbook:v2:user:a');
    expect(typeof raw).toBe('string');
    expect((raw as string).startsWith(SEALED_LOCAL_PREFIX)).toBe(true);
    expect((await readLocal('user:a'))?.data.profile?.height).toBe('171');
    lockAllVaults();
    await expect(readLocal('user:a')).rejects.toBeInstanceOf(LocalVaultLockedError);
});
});
