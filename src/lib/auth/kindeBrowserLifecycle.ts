import { WORKOUT_GRANT_NAME } from '../sync/deviceStorageKeys';

/** Appearance is device presentation only: no owner, consent, vault, replica
 * or journal authority reads this key. Unknown changes (including clear())
 * remain invalidations rather than being silently classified as harmless.
 * The offline workout grant is rewritten by every verified opening: treating
 * it as a change would make two open tabs recheck each other forever.
 */
export function requiresKindeStorageRecheck(event: StorageEvent): boolean {
    return event.key !== 'logbook:appearance:v1' && !event.key?.endsWith(':' + WORKOUT_GRANT_NAME);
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
