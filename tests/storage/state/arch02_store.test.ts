import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useAppStore } from '../../../src/store/useAppStore';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { clearSyncTimers } from '../../../src/store/slices/createSyncSlice';
import { evaluateGuestJournal } from '../../../src/lib/sync/guestJournalStatus';

describe('ARCH-02: createSyncSlice', () => {
    afterEach(() => {
        clearSyncTimers();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    beforeEach(async () => {
        vi.clearAllMocks();
        // AEAD provisioning uses real asynchronous Web Crypto before timer virtualization.
        await prepareUnlockedTestArchive('guest');
        vi.useFakeTimers();
        
        useAppStore.setState({
            dataOwner: 'guest',
            userData: {
                profile: {},
                library: [],
                routines: [],
                customFoods: [],
                history: [],
                nutrition: {},
                activeWorkout: null,
                trainingCycles: [],
                activeCycleId: null,
                supplements: [],
                activePains: [],
                catalogOverrides: {}
            },
            syncing: false,
            saveError: null,
            localPersistenceBlocked: false
        });
    });

    
    it('should resolve with local-pending SyncResult while the consent is withdrawn', async () => {
        vi.mocked(evaluateGuestJournal).mockResolvedValueOnce({ ok: false, status: 'local-pending', error: { code: 'unavailable' } });
        
        const promise = useAppStore.getState().saveUserData((prev) => ({ ...prev!, profile: { ...prev!.profile, height: '180' } }));
        
        // Only the initial 1s debounce belongs to this assertion. Draining
        // all future timers would also run the new 20s foreground recovery.
        await vi.advanceTimersByTimeAsync(1_100);
        const result = await promise;

        expect(result.ok).toBe(false);
        expect(result.status).toBe('local-pending');
        
        const state = useAppStore.getState();
        expect(state.saveError).toBe('Salvataggio in attesa: verifica il consenso ai dati sulla salute.');
    });
    
});
