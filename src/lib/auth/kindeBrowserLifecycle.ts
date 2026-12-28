import { WORKOUT_GRANT_NAME } from '../sync/deviceStorageKeys';
import { KINDE_SIGN_OUT_REQUEST } from './kindeSignOutRequest';

/** Every change made by another tab, including clear(), is an invalidation and
 * is never silently classified as harmless. Two exceptions: every verified
 * opening rewrites the offline workout grant, so two open tabs would recheck
 * each other forever; a sign-out request precedes its answer, and what follows
 * the answer is a change of its own.
 */
export function requiresKindeStorageRecheck(event: StorageEvent): boolean {
    return event.key !== KINDE_SIGN_OUT_REQUEST && !event.key?.endsWith(':' + WORKOUT_GRANT_NAME);
}

/** A bulk intent must not inherit readiness across an observed disconnect.
 * Use only for new commits, never to invalidate an already durable receipt.
 */
export async function withKindeOnlineEditConnection<T>(run: (connected: () => boolean) => Promise<T>): Promise<T> {
    let interrupted = navigator.onLine === false;
    const invalidate = () => { interrupted = true; };
    const connected = () => {
        if (navigator.onLine === false) invalidate();
        return !interrupted;
    };
    const events = typeof window !== 'undefined' ? window : null;
    events?.addEventListener('offline', invalidate);
    try { return await run(connected); }
    finally { events?.removeEventListener('offline', invalidate); }
}
