import { isReloadSessionCurrent, prepareForReload, prepareForRequiredUpdateReload } from './reloadBarrier';
import { isCurrentSession } from './session';
import { KindeCandidateReloadUnsettledError } from './kindeCandidateReloadFence';
import { readWorkerRelease, samePWARelease, workerMatchesRelease, type PWARelease } from '../pwaRelease';
import { checkForWaitingServiceWorker } from '../pwaUpdate';
import { UserMessageError, UPDATE_NEEDS_NETWORK } from '../userMessage';

const REQUIRED_UPDATE_SW_TIMEOUT_MS = 3000;

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function replacementRelease(release: PWARelease | null): release is PWARelease {
    if (!release || samePWARelease(release, { version: __APP_VERSION__, sha: __BUILD_SHA__ })) return false;
    const versionNumbers = (version: string) => version.split('-')[0]!.split('.').map(Number);
    const current = versionNumbers(__APP_VERSION__);
    const candidate = versionNumbers(release.version);
    const firstDifference = candidate.findIndex((component, index) => component !== current[index]);
    return firstDifference === -1 || candidate[firstDifference]! > current[firstDifference]!;
}

async function refreshServiceWorkerForRequiredUpdate(): Promise<(() => boolean) | null> {
    const container = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
    const networkNavigation = () => typeof navigator !== 'undefined' && navigator.onLine !== false && !container?.controller;
    if (!container) return networkNavigation;
    try {
        const registration = await Promise.race([
            container.getRegistration(),
            delay(REQUIRED_UPDATE_SW_TIMEOUT_MS).then(() => null),
        ]);
        if (registration === null) return null;
        if (!registration) return networkNavigation;

        const activeWorker = () => registration.active ?? container.controller;
        const active = activeWorker();
        if (active && replacementRelease(await readWorkerRelease(active)) && activeWorker() === active) {
            return () => active.state === 'activated' && activeWorker() === active;
        }

        // update() may resolve while the replacement worker is still
        // installing. Reuse the same settle barrier as the ordinary update
        // prompt, bounded so a blocked browser cannot trap the reload.
        await Promise.race([
            checkForWaitingServiceWorker(registration, REQUIRED_UPDATE_SW_TIMEOUT_MS),
            delay(REQUIRED_UPDATE_SW_TIMEOUT_MS).then(() => false),
        ]);

        const waiting = registration.waiting;
        if (!waiting) {
            // Another tab may have completed activation while the check was pending.
            const replacement = activeWorker();
            if (replacement && replacementRelease(await readWorkerRelease(replacement))) {
                return () => replacement.state === 'activated' && activeWorker() === replacement;
            }
            return null;
        }
        const expected = await readWorkerRelease(waiting, undefined, 'installed');
        if (!replacementRelease(expected) || registration.waiting !== waiting) return null;

        // An uncontrolled tab may have no controllerchange event. Wait for the
        // targeted worker's activation as well, not merely for postMessage().
        const activated = await new Promise<boolean>(resolve => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const finish = (activated: boolean) => {
                if (settled) return;
                settled = true;
                if (timer !== undefined) clearTimeout(timer);
                waiting.removeEventListener('statechange', check);
                container.removeEventListener('controllerchange', check);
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
            container.addEventListener('controllerchange', check);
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
        if (!activated || !await workerMatchesRelease(waiting, expected)) return null;
        return () => waiting.state === 'activated' && activeWorker() === waiting;
    } catch {
        return null;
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
    const mayNavigate = await refreshServiceWorkerForRequiredUpdate();
    if (!isCurrentSession(session)) {
        throw new Error('Sessione cambiata. Ripeti l’aggiornamento.');
    }
    // An asynchronous SW update can outlive a failed local write or a newer
    // workout snapshot; repeat the synchronous safety barrier just before navigation.
    prepareForRequiredUpdateReload();
    if (!mayNavigate?.()) {
        throw new UserMessageError(typeof navigator !== 'undefined' && navigator.onLine === false
            ? UPDATE_NEEDS_NETWORK : 'Aggiornamento non ancora pronto. Riprova tra poco.');
    }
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
