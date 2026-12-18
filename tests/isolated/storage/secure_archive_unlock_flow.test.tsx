import { beforeEach, describe, expect, it, vi } from 'vitest';

const vault = vi.hoisted(() => {
    // The shared jsdom setup can import the readiness module before file mocks.
    // Reload its module graph so this suite controls the actual dependencies.
    vi.resetModules();
    return { unlocked: false, grant: 0 };
});
vi.mock('../../../src/lib/sync/secureArchiveSession', () => ({
    isVaultUnlocked: () => vault.unlocked,
    lockVault: () => { vault.unlocked = false; },
}));
vi.mock('../../../src/lib/sync/secureArchiveMigration', () => ({
    createAndMigrateVault: vi.fn(),
}));
vi.mock('../../../src/lib/db/localPurgeRecovery', () => ({ resumeInterruptedLocalPurge: vi.fn() }));
vi.mock('../../fixtures/accountReplica/db/db_account', () => { throw new Error('Vault readiness must not load legacy account code'); });
vi.mock('../../fixtures/accountReplica/accountClient', () => { throw new Error('Vault readiness must not import Account'); });

import { createAndMigrateVault } from '../../../src/lib/sync/secureArchiveMigration';
import { beginLocalPurge, markLocalPurgeComplete } from '../../../src/lib/sync/localPurgeFence';
import { resumeInterruptedLocalPurge } from '../../../src/lib/db/localPurgeRecovery';
import {
    cancelLocalVaultReadiness, ensureLocalVaultReady,
} from '../../../src/lib/sync/secureArchiveUnlockFlow';

const owner = 'user:readiness-race';
type ControlledAttempt = { finish: () => void; fail: () => void };
let attempts: ControlledAttempt[];

beforeEach(() => {
    vault.unlocked = false;
    vault.grant = 0;
    attempts = [];
    localStorage.removeItem('logbook:local-purge-fence:v1:guest');
    vi.mocked(resumeInterruptedLocalPurge).mockReset().mockResolvedValue(undefined);
    vi.mocked(createAndMigrateVault).mockReset().mockImplementation((_owner, isCurrent) =>
        new Promise<Awaited<ReturnType<typeof createAndMigrateVault>>>((resolve, reject) => {
            attempts.push({
                finish: () => {
                    // Model the production unlock boundary: a cancelled request
                    // must not publish a capability after an asynchronous wait.
                    if (isCurrent?.() === false) {
                        reject(new Error('readiness cancelled'));
                        return;
                    }
                    vault.unlocked = true;
                    const grant = ++vault.grant;
                    const isGrantCurrent = () => vault.unlocked && vault.grant === grant;
                    resolve({
                        isCurrent: isGrantCurrent,
                        release: () => { if (isGrantCurrent()) vault.unlocked = false; },
                    });
                },
                fail: () => reject(new Error('storage unavailable')),
            });
        }),
    );
});

async function expectStarted(count: number): Promise<void> {
    await vi.waitFor(() => expect(attempts).toHaveLength(count));
}

describe('cancelled secure archive readiness', () => {
    it('reopens a guest with a retired purge fence without replaying deletion or loading account code', async () => {
        beginLocalPurge('guest');
        markLocalPurgeComplete('guest');
        const pending = ensureLocalVaultReady('guest');
        await expectStarted(1);
        expect(resumeInterruptedLocalPurge).not.toHaveBeenCalled();
        attempts[0].finish();
        await pending;
        expect(vault.unlocked).toBe(true);
    });

    it('awaits actual incomplete purge recovery before provisioning the guest vault', async () => {
        beginLocalPurge('guest');
        let completeRecovery!: () => void;
        vi.mocked(resumeInterruptedLocalPurge).mockImplementationOnce(() => new Promise<void>(resolve => {
            completeRecovery = resolve;
        }));
        const pending = ensureLocalVaultReady('guest');
        await vi.waitFor(() => expect(resumeInterruptedLocalPurge).toHaveBeenCalledWith('guest'));
        expect(attempts).toHaveLength(0);
        markLocalPurgeComplete('guest');
        completeRecovery();
        await expectStarted(1);
        attempts[0].finish();
        await pending;
        expect(vault.unlocked).toBe(true);
    });

    it('preserves a newer successful readiness when the old operation finishes last', async () => {
        const old = ensureLocalVaultReady(owner);
        await expectStarted(1);
        cancelLocalVaultReadiness(owner);
        await old;
        const newer = ensureLocalVaultReady(owner);
        await expectStarted(2);
        attempts[1].finish();
        await newer;
        expect(vault.unlocked).toBe(true);
        attempts[0].finish();
        await Promise.resolve();
        expect(vault.unlocked).toBe(true);
    });

    it('revokes a capability published immediately before cancellation', async () => {
        const pending = ensureLocalVaultReady(owner);
        await expectStarted(1);
        attempts[0].finish();
        expect(vault.unlocked).toBe(true);
        cancelLocalVaultReadiness(owner);
        await pending;
        expect(vault.unlocked).toBe(false);
    });

    it('does not publish a capability from a cancelled request without a successor', async () => {
        const pending = ensureLocalVaultReady(owner);
        await expectStarted(1);
        cancelLocalVaultReadiness(owner);
        await pending;
        attempts[0].finish();
        await Promise.resolve();
        expect(vault.unlocked).toBe(false);
    });

    it('does not leave an abandoned capability when both requests are cancelled', async () => {
        const old = ensureLocalVaultReady(owner);
        await expectStarted(1);
        cancelLocalVaultReadiness(owner);
        await old;
        const newer = ensureLocalVaultReady(owner);
        await expectStarted(2);
        cancelLocalVaultReadiness(owner);
        await newer;
        attempts[0].finish();
        attempts[1].fail();
        await Promise.resolve();
        expect(vault.unlocked).toBe(false);

        const recovered = ensureLocalVaultReady(owner);
        await expectStarted(3);
        attempts[2].finish();
        await recovered;
        expect(vault.unlocked).toBe(true);
    });

    it('preserves an independently accepted fast-path readiness', async () => {
        const old = ensureLocalVaultReady(owner);
        await expectStarted(1);
        cancelLocalVaultReadiness(owner);
        await old;
        vault.unlocked = true;
        await ensureLocalVaultReady(owner);
        attempts[0].finish();
        await Promise.resolve();
        expect(vault.unlocked).toBe(true);
    });

    it('does not revoke a successfully published key when another caller reuses the pending request', async () => {
        const first = ensureLocalVaultReady(owner);
        const second = ensureLocalVaultReady(owner);
        expect(second).toBe(first);
        await expectStarted(1);
        attempts[0].finish();
        await first;
        expect(vault.unlocked).toBe(true);
    });
});
