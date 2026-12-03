import equal from 'fast-deep-equal';
import { readBrowserValueStrict, removeBrowserValue, writeBrowserJson } from '../sync/browserStorage';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { readLocal } from '../sync/localArchiveBootstrap';
import { captureSession, GUEST_SESSION_KEY, isActiveGuestSession, isCurrentSession } from '../sync/session';
import { readVaultControl, requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import {
    assertKindeGuestTransferEnvelopeReady,
    assertKindeGuestTransferSourceStillIntact,
    type KindeGuestTransferSource,
} from './kindeCandidateGuestTransferSource';

// Owner-scoped non-secret reservation. The guest purge inventory includes this
// key; the tab receipt is deliberately NOT shared via localStorage.
const KEY = 'logbook:v2:guest:kinde-transfer-intent';
const TAB_RECEIPT_KEY = 'logbook:kinde-guest-transfer-tab-intent';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const HEX_128 = /^[0-9a-f]{32}$/;

export type KindeGuestTransferIntent = {
    version: 1;
    id: string;
    mode: 'login' | 'register';
    startedAt: number;
    source: KindeGuestTransferSource['witness'];
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: string[]): boolean {
    const keys = Object.keys(value);
    return keys.length === expected.length && keys.every(key => expected.includes(key));
}

function parseIntent(raw: string): KindeGuestTransferIntent {
    let value: unknown;
    try { value = JSON.parse(raw); }
    catch { throw new Error('Prenotazione Kinde locale non leggibile: dati ospite conservati.'); }
    if (!isRecord(value)
        || !hasExactKeys(value, ['version', 'id', 'mode', 'startedAt', 'source'])
        || value.version !== 1 || typeof value.id !== 'string' || !HEX_128.test(value.id)
        || (value.mode !== 'login' && value.mode !== 'register')
        || !Number.isSafeInteger(value.startedAt) || (value.startedAt as number) <= 0
        || !isRecord(value.source)
        || !hasExactKeys(value.source, ['guestGeneration', 'sourceRevision', 'vaultEpoch', 'guestConsentMarker'])
        || typeof value.source.guestGeneration !== 'string' || !HEX_128.test(value.source.guestGeneration)
        || typeof value.source.vaultEpoch !== 'string' || !HEX_128.test(value.source.vaultEpoch)
        || !Number.isSafeInteger(value.source.sourceRevision) || (value.source.sourceRevision as number) < 0
        || (value.source.guestConsentMarker !== null && typeof value.source.guestConsentMarker !== 'string')) {
        throw new Error('Prenotazione Kinde locale non valida: non sostituire né eliminare i dati ospite.');
    }
    return value as KindeGuestTransferIntent;
}

// Browser opener/duplicate-tab flows can clone sessionStorage. This receipt
// only fences ordinary tab transitions; never use it as an authentication
// factor, unique browsing-context identity, or permission to import/purge.
function readTabReceipt(): string | null {
    if (typeof sessionStorage === 'undefined') throw new Error('Identità della scheda non verificabile.');
    return sessionStorage.getItem(TAB_RECEIPT_KEY);
}

function assertUnexpired(intent: KindeGuestTransferIntent): void {
    const elapsed = Date.now() - intent.startedAt;
    if (elapsed < 0 || elapsed > MAX_AGE_MS) {
        throw new Error('Tentativo Kinde scaduto o data non attendibile: ripetere una scelta esplicita.');
    }
}

/**
 * This is ONLY a pre-OAuth reservation: no Kinde identity, health consent,
 * replica membership, account write, or D1 acknowledgement is recorded here.
 * A redirect return needs its own proven OAuth callback and trusted consent.
 * An absent tab receipt after a browser restart must not auto-adopt this record.
 * A copied sessionStorage receipt is not a unique tab proof either: the
 * OAuth Worker must independently bind the attempt to the current session.
 */
export type KindeGuestTransferReservationState =
    | { kind: 'absent' }
    | { kind: 'own-tab' | 'other-tab'; intent: KindeGuestTransferIntent; expired: boolean };

/**
 * Read-only UI inventory. An expired or foreign-tab reservation is not free
 * space: only an explicit, fenced cancel/abandon may retire the marker.
 * A corrupt record is an error, never an absent reservation.
 */
export function inspectKindeGuestTransferReservation(): KindeGuestTransferReservationState {
    const raw = readBrowserValueStrict(KEY);
    if (raw === null) return { kind: 'absent' };
    const intent = parseIntent(raw);
    if (!isActiveGuestSession()
        || readBrowserValueStrict(GUEST_SESSION_KEY) !== intent.source.guestGeneration
        || readBrowserValueStrict('logbook:v2:guest:health-consent-withdrawal')
            !== intent.source.guestConsentMarker) {
        throw new Error('Prenotazione Kinde di un’altra generazione ospite.');
    }
    const elapsed = Date.now() - intent.startedAt;
    return {
        kind: readTabReceipt() === intent.id ? 'own-tab' : 'other-tab',
        intent,
        expired: elapsed < 0 || elapsed > MAX_AGE_MS,
    };
}

/** Read a strict, owner-neutral recovery witness AFTER guest mode was left.
 * This is not a tab/OAuth proof and cannot authorize account access or import.
 * Expired reservations remain recoverable for inspection, not for new writes. */
export function readKindeGuestTransferIntentForModeRecovery(): KindeGuestTransferIntent | null {
    const raw = readBrowserValueStrict(KEY);
    return raw === null ? null : parseIntent(raw);
}

/** Require the unexpired local tab receipt; it is not a unique-tab or owner proof. */
export function readKindeGuestTransferIntentForOwnTab(): KindeGuestTransferIntent | null {
    const reservation = inspectKindeGuestTransferReservation();
    if (reservation.kind === 'absent') return null;
    if (reservation.kind !== 'own-tab') {
        throw new Error('Prenotazione Kinde di un’altra scheda.');
    }
    assertUnexpired(reservation.intent);
    return reservation.intent;
}

/**
 * Caller must have obtained the source after the user's explicit choice.
 * A successful write permits only the OAuth navigation; it does not transfer
 * or release the source vault. Recheck the witness under the same guest
 * lifecycle lock that serializes logout and a new guest generation.
 */
export async function reserveKindeGuestTransferIntent(
    source: KindeGuestTransferSource,
    mode: 'login' | 'register',
    stillCurrent: () => boolean = () => true,
): Promise<KindeGuestTransferIntent> {
    if (mode !== 'login' && mode !== 'register') throw new Error('Metodo di accesso non valido.');
    await assertKindeGuestTransferSourceStillIntact(source, stillCurrent);
    return withGuestLifecycleLock(async () => {
        if (!stillCurrent() || !isActiveGuestSession()
            || readBrowserValueStrict(GUEST_SESSION_KEY) !== source.witness.guestGeneration
            || readBrowserValueStrict('logbook:v2:guest:health-consent-withdrawal')
                !== source.witness.guestConsentMarker) {
            throw new Error('Generazione ospite cambiata: nessuna prenotazione.');
        }
        const key = requireUnlockedLocalKey('guest');
        const vault = readVaultControl('guest');
        if (!vault || vault.phase !== 'active' || vault.epoch !== source.witness.vaultEpoch) {
            throw new Error('Vault ospite cambiato: nessuna prenotazione.');
        }
        const local = await readLocal('guest');
        if (!stillCurrent() || !isActiveGuestSession()
            || readBrowserValueStrict('logbook:v2:guest:health-consent-withdrawal')
                !== source.witness.guestConsentMarker
            || requireUnlockedLocalKey('guest') !== key
            || !local || local.revision !== source.witness.sourceRevision) {
            throw new Error('Sorgente ospite modificata o ancora occupata.');
        }
        assertKindeGuestTransferEnvelopeReady(local);
        const data = structuredClone(local.data);
        delete data.legalConsent;
        if (!equal(data, source.data) || !equal(vault, readVaultControl('guest'))) {
            throw new Error('Sorgente ospite non più uguale a quella confermata.');
        }

        // A malformed/expired record is NOT an empty slot. The owner must
        // explicitly cancel the prior attempt before making a new choice.
        const existing = readBrowserValueStrict(KEY);
        if (existing !== null) {
            parseIntent(existing);
            throw new Error('Esiste già un tentativo Kinde: riprenderlo o annullarlo esplicitamente.');
        }
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        const intent: KindeGuestTransferIntent = {
            version: 1,
            id: Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join(''),
            mode,
            startedAt: Date.now(),
            source: { ...source.witness },
        };
        const priorReceipt = readTabReceipt();
        sessionStorage.setItem(TAB_RECEIPT_KEY, intent.id);
        try {
            writeBrowserJson(KEY, intent);
            const saved = readBrowserValueStrict(KEY);
            if (saved === null || !equal(parseIntent(saved), intent)) {
                throw new Error('Prenotazione Kinde non verificabile nello storage.');
            }
        } catch (error) {
            // If the shared write might have succeeded, retain the receipt so
            // this tab can explicitly recover/cancel it. Never purge the guest.
            if (readBrowserValueStrict(KEY) === null) {
                if (priorReceipt === null) sessionStorage.removeItem(TAB_RECEIPT_KEY);
                else sessionStorage.setItem(TAB_RECEIPT_KEY, priorReceipt);
            }
            throw error;
        }
        if (!stillCurrent() || !isActiveGuestSession()
            || readBrowserValueStrict('logbook:v2:guest:health-consent-withdrawal')
                !== source.witness.guestConsentMarker) {
            throw new Error('Generazione o consenso ospite cambiati: tentativo conservato per scelta esplicita.');
        }
        return intent;
    });
}

/** Recheck before any future owner transaction; this does not prove Auth. */
export async function revalidateKindeGuestTransferIntent(
    intent: KindeGuestTransferIntent,
    source: KindeGuestTransferSource,
    stillCurrent: () => boolean = () => true,
): Promise<void> {
    const matches = () => {
        const saved = readKindeGuestTransferIntentForOwnTab();
        return saved !== null && equal(saved, intent) && equal(saved.source, source.witness);
    };
    if (!stillCurrent() || !matches()) throw new Error('Prenotazione ospite sostituita.');
    await assertKindeGuestTransferSourceStillIntact(source, stillCurrent);
    if (!stillCurrent() || !matches()) throw new Error('Prenotazione ospite sostituita durante il controllo.');
}

/** Cancel a reserved attempt only in its original tab; never touch guest data. */
export async function cancelKindeGuestTransferIntent(expectedId: string): Promise<void> {
    await withGuestLifecycleLock(async () => {
        const raw = readBrowserValueStrict(KEY);
        if (raw === null) return;
        const current = parseIntent(raw); // expired attempts remain explicitly cancellable
        if (current.id !== expectedId || readTabReceipt() !== expectedId
            || !isActiveGuestSession()
            || readBrowserValueStrict(GUEST_SESSION_KEY) !== current.source.guestGeneration) {
            throw new Error('Un’altra scheda o un’altra generazione è proprietaria della prenotazione.');
        }
        const guest = await readLocal('guest');
        if (!guest || guest.guestKindeHandoff) {
            throw new Error('Passaggio Kinde già preparato: ritira prima il marker e l’eventuale escrow cifrato.');
        }
        if (readBrowserValueStrict(KEY) !== raw) {
            throw new Error('Prenotazione Kinde modificata durante l’annullamento: dati preservati.');
        }
        // Reservation-only cancellation does not delete guest business or device drafts.
        removeBrowserValue(KEY);
        sessionStorage.removeItem(TAB_RECEIPT_KEY);
    });
}

/**
 * Explicit recovery for a browser restart that lost its tab-scoped receipt.
 * Another tab's shared reservation is never silently adopted as OAuth proof:
 * this operation only retires the non-secret reservation after proving the
 * same live guest generation and readable vault. It does NOT transfer data.
 */
export async function abandonKindeGuestTransferIntentExplicitly(
    expectedId: string,
    stillCurrent: () => boolean = () => true,
): Promise<void> {
    const session = captureSession();
    const scoped = () => stillCurrent() && session.owner === 'guest'
        && isCurrentSession(session) && isActiveGuestSession();
    if (!scoped()) throw new Error('Solo la generazione ospite corrente può annullare il tentativo.');
    await withGuestLifecycleLock(async () => {
        if (!scoped()) throw new Error('Generazione ospite cambiata.');
        const raw = readBrowserValueStrict(KEY);
        if (raw === null) return;
        const intent = parseIntent(raw);
        if (intent.id !== expectedId || intent.source.guestGeneration !== session.guestSessionId) {
            throw new Error('Prenotazione appartenente a un altro tentativo o proprietario.');
        }
        const key = requireUnlockedLocalKey('guest');
        const vault = readVaultControl('guest');
        if (!vault || vault.phase !== 'active' || vault.epoch !== intent.source.vaultEpoch) {
            throw new Error('Archivio ospite cambiato: nessuna prenotazione eliminata.');
        }
        const saved = await readLocal('guest');
        if (!saved || saved.guestKindeHandoff || !scoped()
            || requireUnlockedLocalKey('guest') !== key
            || !equal(vault, readVaultControl('guest')) || readBrowserValueStrict(KEY) !== raw) {
            throw new Error('Impossibile verificare l’archivio e l’intento originali.');
        }
        // No business bytes, IndexedDB envelope, session or OAuth state changes.
        removeBrowserValue(KEY);
        if (readTabReceipt() === expectedId) sessionStorage.removeItem(TAB_RECEIPT_KEY);
    });
}
