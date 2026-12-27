import { create } from 'zustand';
import { createDataSlice, type DataSlice } from './slices/createDataSlice';
import { createWorkoutSlice, type WorkoutSlice } from './slices/createWorkoutSlice';
import { createSyncSlice, type SyncSlice } from './slices/createSyncSlice';
import { captureSession, isActiveGuestSession } from '../lib/sync/session';
import { persistOwnerBoundWorkoutSnapshot } from '../lib/sync/deviceCriticalState';
import { draftRegistry } from '../lib/utils/draftRegistry';
import { UPDATE_REQUIRED_EVENT } from '../lib/schemaEvolution';

export interface AppState extends DataSlice, WorkoutSlice, SyncSlice {}

export const useAppStore = create<AppState>()((...a) => ({
    ...createDataSlice(...a),
    ...createWorkoutSlice(...a),
    ...createSyncSlice(...a),
}));

if (typeof window !== 'undefined') {
    window.addEventListener(UPDATE_REQUIRED_EVENT, event => {
        useAppStore.getState().setUpdateRequired((event as CustomEvent).detail);
    });
}

// A failed device-critical write invalidates outstanding sync completions,
// without deleting the owner's durable journal or invalidating its session.
useAppStore.subscribe((state, previous) => {
    if (state.localPersistenceBlocked && !previous.localPersistenceBlocked) {
        state.settleBlockedSyncJobs();
    }
});

// PWA FIX: Synchronously save the local workout to localStorage when the app goes into the background.
// This ensures that if the OS suspends or kills the PWA immediately, text still held by a mounted field
// and not yet in the store is not lost.
if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            try {
                // Preserve pre-flush evidence against a newer competing tab.
                const beforeFlush = useAppStore.getState().localWorkout;
                draftRegistry.flushAll({ strict: true });
                const state = useAppStore.getState();
                if (state.localPersistenceBlocked) throw new Error('Persistenza locale bloccata.');
                if (state.userData === null && state.dataOwner === null && state.localWorkout === null) return;
                const session = captureSession();
                persistOwnerBoundWorkoutSnapshot(session, state.dataOwner, state.localWorkout, beforeFlush);
            } catch (error) {
                console.error('Persistenza device-critical fallita durante visibilitychange:', error);
                useAppStore.setState({
                    localPersistenceBlocked: true,
                    syncHealth: 'failed',
                    syncPresentation: 'normal',
                    saveError: 'Impossibile mettere al sicuro le ultime modifiche sul dispositivo. Riapri TheLogBook prima di continuare.',
                });
            }
        }
    });
}

// Foreground resume settles saves left open while the app was suspended.
if (typeof window !== 'undefined') {
    const resume = () => {
        // The login screen resolves to the guest owner as a storage fallback,
        // even after logout has retired that archive.
        if (!isActiveGuestSession()) return;
        void useAppStore.getState().flushPendingSyncs().catch(error => {
            console.warn('Ripresa del salvataggio non completata:', error);
        });
    };
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resume(); });
}

// PWA FIX: Sync App Badge with active local workout
if (typeof navigator !== 'undefined' && 'setAppBadge' in navigator) {
    useAppStore.subscribe((state, prevState) => {
        const hasWorkout = !!state.localWorkout;
        const hadWorkout = !!prevState.localWorkout;
        
        if (hasWorkout && !hadWorkout) {
            try {
                (navigator as any).setAppBadge(1).catch(() => {});
            } catch {
                // Ignore
            }
        } else if (!hasWorkout && hadWorkout) {
            try {
                (navigator as any).clearAppBadge().catch(() => {});
            } catch {
                // Ignore
            }
        }
    });
    
    // Initial check
    setTimeout(() => {
        if (useAppStore.getState().localWorkout) {
            try {
                (navigator as any).setAppBadge(1).catch(() => {});
            } catch {}
        } else {
            try {
                (navigator as any).clearAppBadge().catch(() => {});
                if (import.meta.env.DEV) {
                    console.log('[AppBadge] Cleared orphan badge at startup');
                }
            } catch {}
        }
    }, 1000);
}
