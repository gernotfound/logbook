import { z } from 'zod';
import type { LegalConsent } from '../../types';
import { LEGAL_VERSIONS } from '../legalVersions';
import { readBrowserValueStrict, removeBrowserValue, writeBrowserValue } from '../sync/browserStorage';
import { deviceKey, WORKOUT_GRANT_NAME } from '../sync/deviceStorageKeys';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { assertNoLocalPurge } from '../sync/localPurgeFence';
import { digest, generation, hash, positive } from '../sync/onlineSessionLocal';
import { userOwner } from '../sync/owner';
import { readVaultControl } from '../sync/secureArchiveSession';
import { discardWorkoutOfReplacedSession } from '../sync/replacedSessionDrafts';
import { captureKindeCandidateSessionFence } from './kindeCandidateClient';

/** Lets the workout session, and nothing else, open on this device without
 * asking the server again (PO 2026-12-24). Every verified opening of the diary
 * renews it; it stops with the session cookie, its deadline, a sign-out, a
 * withdrawn consent, new legal texts or a deleted local archive. */
const grantSchema = z.strictObject({
    version: z.literal(2),
    uid: z.string().regex(/^k_[A-Za-z0-9_-]{43}$/),
    fenceEpoch: positive, healthConsentRevision: generation, recoveryGeneration: positive,
    sessionWitness: hash,
    deadline: z.strictObject({ observedAtMs: positive, expiresAtMs: positive, requestWallMs: positive }),
    legalConsent: z.record(z.string(), z.unknown()),
    // The texts accepted last: `legalConsent` keeps the first ones, as the archive does.
    acceptedLegal: z.strictObject({ privacy: z.string(), terms: z.string() }),
});
type Stored = z.infer<typeof grantSchema>;

export type KindeWorkoutGrant = Pick<Stored, 'fenceEpoch' | 'healthConsentRevision' | 'recoveryGeneration' | 'sessionWitness'> & {
    owner: string;
    legalConsent: LegalConsent;
    isCurrent: () => boolean;
    /** Server time estimated without a connection. */
    serverNow: () => number;
};

const GRANT_KEY = new RegExp('^logbook:v2:(user:k_[A-Za-z0-9_-]{43}):' + WORKOUT_GRANT_NAME + '$');
const REPLACEMENT_NAME = 'workout-session-replacement';
const REPLACEMENT_KEY = new RegExp('^logbook:v2:(user:k_[A-Za-z0-9_-]{43}):' + REPLACEMENT_NAME + '$');
const replacementSchema = z.strictObject({ sessionWitness: hash, healthConsentRevision: generation });
// The network can correct the device clock slightly while the app is open.
const CLOCK_CORRECTION_MS = 5 * 60_000;

export const deviceKeys = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '');

function read(owner: string): Stored | null {
    const raw = readBrowserValueStrict(deviceKey(WORKOUT_GRANT_NAME, owner));
    const stored = raw === null ? null : grantSchema.parse(JSON.parse(raw));
    return stored && userOwner(stored.uid) === owner ? stored : null;
}

export function rememberKindeWorkoutGrant({ uid, fenceEpoch, healthConsentRevision, recoveryGeneration, sessionWitness, deadline, legalConsent }:
Omit<Stored, 'version' | 'legalConsent' | 'acceptedLegal'> & { legalConsent: LegalConsent }) {
    const { observedAtMs, expiresAtMs, requestWallMs } = deadline;
    const grant = grantSchema.parse({ version: 2, uid, fenceEpoch, healthConsentRevision, recoveryGeneration, sessionWitness,
        deadline: { observedAtMs, expiresAtMs, requestWallMs }, legalConsent, acceptedLegal: LEGAL_VERSIONS });
    writeBrowserValue(deviceKey(WORKOUT_GRANT_NAME, userOwner(uid)), JSON.stringify(grant));
    removeBrowserValue(deviceKey(REPLACEMENT_NAME, userOwner(uid)));
}

/** The server refused this session: nothing on the device may outlive that answer. */
export function forgetKindeWorkoutGrants() {
    for (const key of deviceKeys()) if (GRANT_KEY.test(key)) removeBrowserValue(key);
}

/** Capture the old owner before the signed-out screen closes its workout
 * lease and invalidates the grant. Cleanup still requires the pinned denial. */
export async function prepareSupersededWorkoutCleanup(csrf: string, proof: string, stillCurrent: () => boolean) {
    const witness = await digest(csrf);
    const owners = new Set(deviceKeys().flatMap(key => {
        const match = GRANT_KEY.exec(key) ?? REPLACEMENT_KEY.exec(key);
        return match ? [match[1]!] : [];
    }));
    for (const owner of owners) {
        if (await digest('logbook:workout-replacement:v1:' + owner + ':' + witness) !== proof) continue;
        if (!stillCurrent()) return null;
        const marker = deviceKey(REPLACEMENT_NAME, owner);
        const raw = readBrowserValueStrict(marker);
        const grant = read(owner);
        const previous = grant ?? (raw === null ? null : replacementSchema.parse(JSON.parse(raw)));
        if (previous?.sessionWitness !== witness) return null;
        const consentRevision = previous.healthConsentRevision;
        const replacement = JSON.stringify({ sessionWitness: witness, healthConsentRevision: consentRevision });
        // Keep the witness through a closed page or a lock held by another tab.
        // It can authorize a retry only with a fresh server denial and proof.
        writeBrowserValue(marker, replacement);
        const permitted = () => {
            if (!stillCurrent() || readBrowserValueStrict(marker) !== replacement) return false;
            const latest = read(owner);
            return latest === null || (latest.sessionWitness === witness && latest.healthConsentRevision === consentRevision);
        };
        return async () => {
            await discardWorkoutOfReplacedSession(owner, consentRevision, permitted);
            if (permitted()) removeBrowserValue(marker);
        };
    }
    return null;
}

export async function findKindeWorkoutGrant(browserCookies?: () => string): Promise<KindeWorkoutGrant | null> {
    let fence: ReturnType<typeof captureKindeCandidateSessionFence>;
    try { fence = captureKindeCandidateSessionFence({ stillCurrent: () => true, browserCookies }); }
    catch { return null; }
    const sessionWitness = await digest(fence.csrfToken);
    for (const key of deviceKeys()) {
        const owner = GRANT_KEY.exec(key)?.[1];
        if (!owner) continue;
        let found: Stored | null;
        try { found = read(owner); } catch { continue; }
        if (found?.sessionWitness !== sessionWitness) continue;
        const { fenceEpoch, healthConsentRevision, recoveryGeneration } = found;
        const legalConsent = found.legalConsent as unknown as LegalConsent;
        const isCurrent = () => {
            try {
                // Read again: a later opening moves the deadline, a refusal removes it.
                const latest = read(owner);
                if (!fence.stillCurrent() || latest?.sessionWitness !== sessionWitness || latest.fenceEpoch !== fenceEpoch
                    || latest.healthConsentRevision !== healthConsentRevision || latest.recoveryGeneration !== recoveryGeneration
                    || latest.acceptedLegal.privacy !== LEGAL_VERSIONS.privacy || latest.acceptedLegal.terms !== LEGAL_VERSIONS.terms) return false;
                assertNoLocalPurge(owner);
                const { observedAtMs, expiresAtMs, requestWallMs } = latest.deadline;
                const elapsed = Date.now() - requestWallMs;
                return elapsed > -CLOCK_CORRECTION_MS && elapsed < expiresAtMs - observedAtMs
                    && isKindeAccountLocalFitnessClear(owner, healthConsentRevision)
                    && readVaultControl(owner)?.phase === 'active';
            } catch { return false; }
        };
        if (!isCurrent()) continue;
        const { observedAtMs, requestWallMs } = found.deadline;
        return { owner, fenceEpoch, healthConsentRevision, recoveryGeneration, sessionWitness, legalConsent, isCurrent,
            serverNow: () => observedAtMs + Math.max(0, Date.now() - requestWallMs) };
    }
    return null;
}
