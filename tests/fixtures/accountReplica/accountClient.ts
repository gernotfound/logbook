import {
    auth,
    EmailAuthProvider,
    signInWithPopup,
    signInWithRedirect,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    reauthenticateWithCredential,
    reauthenticateWithPopup,
    reauthenticateWithRedirect,
    reload,
    sendEmailVerification,
    validatePassword,
    getRedirectResult,
    signOut,
    onAuthStateChanged,
} from '../localAccountSession';
import { waitForPendingWrites } from '../localDocumentStore';
import { ensureAppCheckProvider, initAppCheck, type AppCheckResult } from './appCheck';

export const appHandle = {};

// Do not initialize reCAPTCHA on module import. The Kinde-first guest
// runtime still imports legacy account modules but must not invoke external
// identity providers. getDb() initializes the capability check before any document
// client, while ensureAppCheck() initializes it before credential acquisition.
// Both protected cloud operations fail closed when App Check cannot initialize.

export class AppCheckUnavailableError extends Error {
    readonly code = 'app-check-unavailable';
    readonly phase: AppCheckResult['phase'];
    readonly retryable: boolean;

    constructor(result: AppCheckResult) {
        super(
            result.reason ?? result.tokenError ?? `App Check non disponibile (${result.phase})`,
            result.error !== undefined ? { cause: result.error } : undefined,
        );
        this.name = 'AppCheckUnavailableError';
        this.phase = result.phase;
        this.retryable = result.retryable;
    }
}

// Share only the in-flight token bootstrap. A failed initial token acquisition
// must be retryable on a later foreground/sync attempt instead of being cached
// for the lifetime of the page. Production cloud callers fail closed when App
// Check is unavailable; non-production runs may omit the site key so emulator and
// deterministic persistence tests can exercise documents without reCAPTCHA.
export let appCheckPromise: Promise<AppCheckResult> | null = null;
export const ensureAppCheck = (): Promise<AppCheckResult> => {
    if (!appCheckPromise) {
        const inFlight = initAppCheck(appHandle).then((result) => {
            const disabledOutsideProduction = result.disabled === true && !import.meta.env.PROD;
            if (!result.success && !disabledOutsideProduction) {
                const error = new AppCheckUnavailableError(result);
                console.warn("App Check non pronto per il cloud:", result.reason ?? result.tokenError ?? result.phase);
                throw error;
            }
            return result;
        }).catch((error: unknown) => {
            console.warn("Errore durante l'inizializzazione di App Check:", error);
            throw error;
        });
        appCheckPromise = inFlight;
        void inFlight.finally(() => {
            if (appCheckPromise === inFlight) appCheckPromise = null;
        }).catch(() => {
            // The original promise carries the rejection to the caller; this
            // observer exists only to clear the in-flight singleton safely.
        });
    }
    return appCheckPromise;
};

let _db: object | null = null;
export const getDb = () => {
    if (!_db) {
        // Idempotent guard: keeps ordering explicit even if tests reset the
        // capability check before a document client is constructed.
        ensureAppCheckProvider(appHandle);
        _db = {};
    }
    return _db;
};

const provider = {
    setCustomParameters(parameters: Record<string, string>) {
        return parameters;
    },
};

export {
    auth,
    provider,
    EmailAuthProvider,
    signInWithPopup,
    signInWithRedirect,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    reauthenticateWithCredential,
    reauthenticateWithPopup,
    reauthenticateWithRedirect,
    reload,
    sendEmailVerification,
    validatePassword,
    getRedirectResult,
    signOut,
    onAuthStateChanged,
    waitForPendingWrites
};