import { WORKOUT_GRANT_NAME } from '../sync/deviceStorageKeys';

/** Every change made by another tab, including clear(), is an invalidation and
 * is never silently classified as harmless. The offline workout grant is the
 * only exception: every verified opening rewrites it, so treating it as a
 * change would make two open tabs recheck each other forever.
 */
export function requiresKindeStorageRecheck(event: StorageEvent): boolean {
    return !event.key?.endsWith(':' + WORKOUT_GRANT_NAME);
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
