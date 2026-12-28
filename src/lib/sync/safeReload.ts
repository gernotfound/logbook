import { isReloadSessionCurrent, prepareForReload, prepareForRequiredUpdateReload } from './reloadBarrier';
import { isCurrentSession } from './session';
import { KindeCandidateReloadUnsettledError } from './kindeCandidateReloadFence';
import { checkForWaitingServiceWorker } from '../pwaUpdate';
import { UserMessageError, UPDATE_NEEDS_NETWORK } from '../userMessage';

const REQUIRED_UPDATE_SW_TIMEOUT_MS = 3000;

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function refreshServiceWorkerForRequiredUpdate(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
    try {
        const registration = await Promise.race([
            navigator.serviceWorker.getRegistration(),
            delay(REQUIRED_UPDATE_SW_TIMEOUT_MS).then(() => undefined),
        ]);
        if (!registration) return false;

        // update() may resolve while the replacement worker is still
        // installing. Reuse the same settle barrier as the ordinary update
        // prompt, bounded so a blocked browser cannot trap the reload.
        await Promise.race([
            checkForWaitingServiceWorker(registration, REQUIRED_UPDATE_SW_TIMEOUT_MS),
            delay(REQUIRED_UPDATE_SW_TIMEOUT_MS).then(() => false),
        ]);

        const waiting = registration.waiting;
        if (!waiting) return false;

        // An uncontrolled tab may have no controllerchange event. Wait for the
        // targeted worker's activation as well, not merely for postMessage().
        return await new Promise<boolean>(resolve => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const finish = (activated: boolean) => {
                if (settled) return;
                settled = true;
                if (timer !== undefined) clearTimeout(timer);
                waiting.removeEventListener('statechange', check);
                navigator.serviceWorker.removeEventListener('controllerchange', check);
                resolve(activated);
            };
            const check = () => {
                if (waiting.state === 'activated') {
                    finish(true);
                } else if (waiting.state === 'redundant') {
                    finish(false);
                }
            };
            waiting.addEventListener('statechange', check);
            navigator.serviceWorker.addEventListener('controllerchange', check);
            timer = setTimeout(() => {
                check();
                finish(false);
            }, REQUIRED_UPDATE_SW_TIMEOUT_MS);
            try {
                waiting.postMessage({ type: 'SKIP_WAITING' });
                check();
            } catch {
                finish(false);
            }
        });
    } catch {
        // The update check is best-effort. A navigation reload still gives the browser
        // a chance to refresh the app shell when connectivity is available.
        return false;
    }
}

/**
 * Performs a hard browser reload only after the current session has been
 * durably reconciled with the local IndexedDB envelope and synchronous
 * device-critical state.
 *
 * The reload callback is injectable so the safety contract can be tested
 * without mutating jsdom's Location object.
 */
export async function safeHardReload(
    reload: () => void = () => window.location.reload(),
    options: { discardUnverifiedInMemoryData?: boolean } = {},
): Promise<void> {
    const session = await prepareForReload(options);
    if (!isReloadSessionCurrent(session)) {
        throw new Error('Sessione cambiata. Ripeti l’operazione.');
    }
    reload();
}

export async function requiredUpdateHardReload(reload: () => void = () => window.location.reload()): Promise<void> {
    // A future persisted schema cannot be parsed safely by the normal reload barrier.
    // Preserve only the owner-scoped device-critical workout snapshot, then attempt to
    // activate a waiting service worker before reloading into the newer application.
    const session = prepareForRequiredUpdateReload();
    const replacementActivated = await refreshServiceWorkerForRequiredUpdate();
    if (!isCurrentSession(session)) {
        throw new Error('Sessione cambiata. Ripeti l’aggiornamento.');
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false && !replacementActivated) {
        throw new UserMessageError(UPDATE_NEEDS_NETWORK);
    }
    // An asynchronous SW update can outlive a failed local write or a newer
    // workout snapshot; repeat the synchronous safety barrier just before navigation.
    prepareForRequiredUpdateReload();
    reload();
}

const SETTLE_TIMEOUT_MS = 10_000;
const SETTLE_RETRY_MS = 250;

/**
 * The complete barrier, repeated for a bounded time while the account realm is
 * saving, closing or reopening. Every attempt proves the current state from
 * scratch and any other failure is final, so waiting never weakens the check.
 */
export async function prepareForSettledReload(signal: AbortSignal): ReturnType<typeof prepareForReload> {
    const deadline = performance.now() + SETTLE_TIMEOUT_MS;
    for (;;) {
        try {
            return await prepareForReload();
        } catch (error) {
            if (!(error instanceof KindeCandidateReloadUnsettledError)
                || signal.aborted || performance.now() >= deadline) throw error;
        }
        await new Promise(resolve => setTimeout(resolve, SETTLE_RETRY_MS));
    }
}
