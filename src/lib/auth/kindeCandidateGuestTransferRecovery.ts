import equal from 'fast-deep-equal';
import { readBrowserValueStrict, writeBrowserJson } from '../sync/browserStorage';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { readLocal } from '../sync/localArchiveBootstrap';
import {
    readGuestKindeSourceCiphertextDigest,
    isGuestKindeTransferHealthConsentClear,
} from '../sync/guestKindeSourceCiphertext';
import { captureSession, isActiveGuestSession, isCurrentSession } from '../sync/session';
import { readVaultControl, requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import {
    captureKindeCandidatePresenceFence, captureKindeCandidateSessionFence,
    KindeCandidateBoundaryError, submitKindeHostedSignIn,
} from './kindeCandidateClient';
import { readKindeCandidateIdentity } from './kindeCandidateIdentity';
import {
    inspectKindeGuestTransferReservation, type KindeGuestTransferIntent,
} from './kindeCandidateGuestTransferIntent';
import {
    computeKindeGuestHandoffSourceDigest,
    inspectStagedKindeGuestHandoff,
} from './kindeCandidateGuestTransferHandoff';
import {
    assertKindeGuestTransferSourceStillIntact,
    inspectKindeGuestTransferSource,
} from './kindeCandidateGuestTransferSource';
import { assertGuestTransferSessionWitness } from './kindeCandidateGuestTransferPreflight';
import { requestOriginalKindeGuestRegistrationOAuth } from './kindeCandidateGuestTransferStart';

const INTENT_KEY = 'logbook:v2:guest:kinde-transfer-intent';
const TAB_RECEIPT_KEY = 'logbook:kinde-guest-transfer-tab-intent';

type Input = {
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
};

/**
 * Explicit recovery of the ORIGINAL guest→new-account attempt after a browser
 * restart lost its tab-scoped hint. The private Worker must match the original
 * intent to the account of the CURRENT authenticated session; a guest record or Kinde
 * cookie alone is never sufficient. No new OAuth is started, no existing
 * account is adopted, and no business or ciphertext is transferred here.
 *
 * A fresh, server-matched proof may renew the local 24-hour navigation
 * reservation. That timestamp is not an Auth/consent grant; subsequent stages
 * repeat all owner, guest, OAuth, source and D1 fences.
 */
export async function recoverKindeGuestTransferTabExplicitly({
    stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: Input): Promise<KindeGuestTransferIntent> {
    const guest = captureSession();
    const guestCurrent = () => stillCurrent() && guest.owner === 'guest'
        && isCurrentSession(guest) && isActiveGuestSession()
        && isGuestKindeTransferHealthConsentClear();
    if (!guestCurrent()) throw new KindeCandidateBoundaryError();
    const saved = inspectKindeGuestTransferReservation();
    if (saved.kind === 'absent' || saved.intent.mode !== 'register'
        || (saved.kind === 'own-tab' && !saved.expired)) {
        throw new KindeCandidateBoundaryError();
    }
    const original = saved.intent;
    // The guest envelope may already contain the durable handoff marker;
    // source inspection then correctly refuses it, so use the staged source.
    const staged = await inspectStagedKindeGuestHandoff(guestCurrent);
    if (!guestCurrent() || staged.kind === 'staged' && (
        staged.source !== 'intact'
        || staged.record.intentId !== original.id
        || staged.record.guestGeneration !== original.source.guestGeneration
        || staged.record.sourceRevision !== original.source.sourceRevision
        || staged.record.vaultEpoch !== original.source.vaultEpoch
        || staged.record.guestConsentMarker !== original.source.guestConsentMarker)) {
        throw new KindeCandidateBoundaryError();
    }
    const source = staged.kind === 'absent'
        ? await inspectKindeGuestTransferSource(guestCurrent) : null;
    if (!guestCurrent() || source && !equal(source.witness, original.source)) {
        throw new KindeCandidateBoundaryError();
    }
    if (source) await assertKindeGuestTransferSourceStillIntact(source, guestCurrent);
    const originalVault = readVaultControl('guest');
    const originalKey = requireUnlockedLocalKey('guest');
    const originalArchive = await readLocal('guest');
    const digest = await readGuestKindeSourceCiphertextDigest();
    const stagedDigest = staged.kind === 'staged'
        ? await computeKindeGuestHandoffSourceDigest(
            originalArchive!, original.source.sourceRevision,
        ) : null;
    if (!guestCurrent() || !originalArchive
        || originalVault?.phase !== 'active'
        || originalVault.epoch !== original.source.vaultEpoch
        || originalKey !== requireUnlockedLocalKey('guest')
        || (staged.kind === 'staged'
            ? originalArchive.revision !== staged.record.stagedRevision
                || stagedDigest !== staged.record.sourceDigest
                || !equal(originalArchive.guestKindeHandoff, staged.record)
            : originalArchive.revision !== original.source.sourceRevision
                || originalArchive.guestKindeHandoff !== undefined
                || !source || !equal({ ...originalArchive.data, legalConsent: undefined },
                    { ...source.data, legalConsent: undefined }))) {
        throw new KindeCandidateBoundaryError();
    }

    // Recovery after OAuth can land before CSRF exists: identity claims the
    // publication first, then the session fence pins the planted cookie.
    const presence = captureKindeCandidatePresenceFence({
        stillCurrent: guestCurrent, browserCookies,
    });
    // Identity claims the publication and may replace a leftover CSRF, so it
    // cannot inherit the pre-claim cookie pin.
    const first = await readKindeCandidateIdentity({
        stillCurrent: guestCurrent, send, browserCookies,
    });
    if (first.kind !== 'email-verified'
        || (staged.kind === 'staged' && first.principal.uid !== staged.record.targetUid)) {
        throw new KindeCandidateBoundaryError();
    }
    const fence = presence.csrfToken !== null && presence.stillCurrent()
        ? { csrfToken: presence.csrfToken, stillCurrent: presence.stillCurrent }
        : captureKindeCandidateSessionFence({
            stillCurrent: guestCurrent, browserCookies,
        });
    await assertGuestTransferSessionWitness(original, first.principal, fence, send);
    const last = await readKindeCandidateIdentity({
        stillCurrent: fence.stillCurrent, send, browserCookies,
    });
    if (last.kind !== 'email-verified'
        || !equal(last.principal, first.principal)) throw new KindeCandidateBoundaryError();

    return withGuestLifecycleLock(async () => {
        if (!fence.stillCurrent()) throw new KindeCandidateBoundaryError();
        const latest = inspectKindeGuestTransferReservation();
        if (latest.kind === 'absent' || latest.intent.mode !== 'register'
            || !equal(latest.intent, original)
            || latest.kind === 'own-tab' && !latest.expired) {
            throw new KindeCandidateBoundaryError();
        }
        const now = await readLocal('guest');
        const ciphertextDigest = await readGuestKindeSourceCiphertextDigest();
        if (!fence.stillCurrent() || !equal(originalArchive, now)
            || !equal(originalVault, readVaultControl('guest'))
            || requireUnlockedLocalKey('guest') !== originalKey
            || ciphertextDigest !== digest
            || !isGuestKindeTransferHealthConsentClear()) {
            throw new KindeCandidateBoundaryError();
        }
        // A post-OAuth recovery never modifies the original guest envelope.
        // If a valid 24h receipt was lost, only the tab hint is restored.
        // If it expired, renew only the timestamp while preserving the SAME
        // intent ID/source bound to the active server-side OAuth session.
        const refreshed = latest.expired
            ? { ...original, startedAt: Date.now() } : original;
        if (!Number.isSafeInteger(refreshed.startedAt)) {
            throw new KindeCandidateBoundaryError();
        }
        const previous = sessionStorage.getItem(TAB_RECEIPT_KEY);
        sessionStorage.setItem(TAB_RECEIPT_KEY, original.id);
        try {
            if (latest.expired) writeBrowserJson(INTENT_KEY, refreshed);
            const confirmed = inspectKindeGuestTransferReservation();
            if (!fence.stillCurrent() || confirmed.kind !== 'own-tab'
                || confirmed.expired || !equal(confirmed.intent, refreshed)) {
                throw new KindeCandidateBoundaryError();
            }
            return refreshed;
        } catch (error) {
            // If the shared renewal succeeded, retain the receipt so a
            // subsequent explicit recovery can examine it; never erase intent.
            if (readBrowserValueStrict(INTENT_KEY) === JSON.stringify(original)) {
                if (previous === null) sessionStorage.removeItem(TAB_RECEIPT_KEY);
                else sessionStorage.setItem(TAB_RECEIPT_KEY, previous);
            }
            throw error;
        }
    });
}

/**
 * Start a FRESH hosted OAuth callback for the SAME persisted registration.
 * Once the handoff is staged the account exists, so an ordinary sign-in is
 * started instead. The existing Worker proves the immutable guest-registration binding again
 * before issuing a session. No new local guest intent, session claim, guest
 * import, D1 fitness write, or data cleanup is performed here. If Kinde
 * cannot reissue an account session, the original guest remains frozen.
 */
export async function retryOriginalKindeGuestRegistrationOAuth({
    stillCurrent, issuerOrigin, send = fetch,
    appOrigin = window.location.origin,
    navigate = url => window.location.assign(url),
    signIn = current => submitKindeHostedSignIn(document, current),
}: Input & {
    issuerOrigin: string;
    appOrigin?: string;
    navigate?: (url: string) => void;
    signIn?: (stillCurrent: () => boolean) => void;
}): Promise<void> {
    const guest = captureSession();
    const current = () => stillCurrent() && guest.owner === 'guest'
        && isCurrentSession(guest) && isActiveGuestSession()
        && isGuestKindeTransferHealthConsentClear();
    if (!current()) throw new KindeCandidateBoundaryError();
    const reservation = inspectKindeGuestTransferReservation();
    if (reservation.kind === 'absent' || reservation.intent.mode !== 'register') {
        throw new KindeCandidateBoundaryError();
    }
    const original = reservation.intent;
    const vault = readVaultControl('guest');
    const key = requireUnlockedLocalKey('guest');
    const staged = await inspectStagedKindeGuestHandoff(current);
    if (!current() || staged.kind === 'staged' && (
        staged.source !== 'intact'
        || staged.record.intentId !== original.id
        || staged.record.guestGeneration !== original.source.guestGeneration
        || staged.record.sourceRevision !== original.source.sourceRevision
        || staged.record.vaultEpoch !== original.source.vaultEpoch
        || staged.record.guestConsentMarker !== original.source.guestConsentMarker)) {
        throw new KindeCandidateBoundaryError();
    }
    const source = staged.kind === 'absent'
        ? await inspectKindeGuestTransferSource(current) : null;
    const guestRecord = await readLocal('guest');
    const digest = await readGuestKindeSourceCiphertextDigest();
    if (!current() || !vault || vault.phase !== 'active'
        || vault.epoch !== original.source.vaultEpoch
        || !guestRecord || requireUnlockedLocalKey('guest') !== key
        || source && !equal(source.witness, original.source)
        || staged.kind === 'staged' && !equal(guestRecord.guestKindeHandoff, staged.record)) {
        throw new KindeCandidateBoundaryError();
    }
    if (source) await assertKindeGuestTransferSourceStillIntact(source, current);
    // Witness the current Kinde identity before any new hosted attempt.
    // An already verified session of the original intent must be resumed,
    // never replaced by a second registration.
    const identity = await readKindeCandidateIdentity({
        stillCurrent: current, send, browserCookies: () => document.cookie,
    });
    // Another account signed in by mistake cannot finish the staged transfer:
    // a new sign-in replaces it, or the person would have no way out.
    const otherAccount = staged.kind === 'staged' && identity.kind === 'email-verified'
        && identity.principal.uid !== staged.record.targetUid;
    if (!current() || (identity.kind !== 'signed-out' && !otherAccount)) {
        throw new KindeCandidateBoundaryError();
    }
    // A staged handoff proves that the account exists: an ordinary sign-in
    // reaches it, while a registration would need a new invite code and the
    // server never revives a session the person has closed.
    const authorizationUrl = staged.kind === 'staged' ? null
        : await requestOriginalKindeGuestRegistrationOAuth({
            intent: original, issuerOrigin, stillCurrent: current,
            send, appOrigin,
        });

    await withGuestLifecycleLock(async () => {
        if (!current()) throw new KindeCandidateBoundaryError();
        const latest = inspectKindeGuestTransferReservation();
        const after = await readLocal('guest');
        const afterDigest = await readGuestKindeSourceCiphertextDigest();
        if (!current() || latest.kind === 'absent'
            || !equal(latest.intent, original)
            || !equal(after, guestRecord) || afterDigest !== digest
            || !equal(readVaultControl('guest'), vault)
            || requireUnlockedLocalKey('guest') !== key
            || !isGuestKindeTransferHealthConsentClear()) {
            throw new KindeCandidateBoundaryError();
        }
    });
    if (!current()) throw new KindeCandidateBoundaryError();
    if (authorizationUrl === null) signIn(current);
    else navigate(authorizationUrl);
}
