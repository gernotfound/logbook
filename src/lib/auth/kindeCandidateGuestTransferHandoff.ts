import equal from 'fast-deep-equal';
import { get } from 'idb-keyval';
import { guestKindeAccountEscrowStorageKey } from '../sync/guestKindeAccountEscrowRecord';
import { userOwner } from '../sync/owner';
import type { UserData } from '../../types';
import { readLocal } from '../sync/localArchiveBootstrap';
import { validateLocalEnvelope, type LocalEnvelope } from '../sync/localEnvelopeValidation';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { captureSession, isActiveGuestSession, isCurrentSession } from '../sync/session';
import { readVaultControl, requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import type { GuestKindeHandoffRecord } from '../sync/guestKindeHandoffRecord';
import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError } from './kindeCandidateClient';
import {
    readKindeGuestTransferIntentForOwnTab,
    type KindeGuestTransferIntent,
} from './kindeCandidateGuestTransferIntent';
import { inspectKindeGuestTransferAccountPreflight } from './kindeCandidateGuestTransferPreflight';
import {
    assertKindeGuestTransferEnvelopeReady,
    type KindeGuestTransferSource,
} from './kindeCandidateGuestTransferSource';

function withoutGuestConsent(data: UserData): UserData {
    const copy = structuredClone(data);
    delete copy.legalConsent;
    return copy;
}

export async function computeKindeGuestHandoffSourceDigest(
    envelope: LocalEnvelope, sourceRevision = envelope.revision,
): Promise<string> {
    // The marker itself and its metadata-only revision did not exist in the
    // observed source. Hash every OTHER persisted field, not just UserData:
    // an unrevisioned change to baseline, recovery journal or causal state
    // must also make a prepared handoff stale.
    const { guestKindeHandoff: _handoff, ...original } = envelope;
    const bytes = new TextEncoder().encode(JSON.stringify({ ...original, revision: sourceRevision }));
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

function requireGuestSession(current: () => boolean): void {
    if (!current() || !isActiveGuestSession()) throw new KindeCandidateBoundaryError();
}

export type GuestKindeHandoffObservation =
    | { kind: 'absent' }
    | { kind: 'staged'; record: Readonly<GuestKindeHandoffRecord>;
        source: 'intact' | 'changed-requires-new-choice' };

/**
 * Read a guest-vault handoff after a reload without silently adopting it as
 * OAuth proof, account access or consent. A guest that was already retired
 * cannot be recovered through this API: the owner switch must NOT be enabled
 * until a separate crash-resumable escrow can be reopened on the account side.
 */
export async function inspectStagedKindeGuestHandoff(
    stillCurrent: () => boolean = () => true,
): Promise<GuestKindeHandoffObservation> {
    const session = captureSession();
    const current = () => stillCurrent() && session.owner === 'guest'
        && isCurrentSession(session) && isActiveGuestSession();
    requireGuestSession(current);
    return withGuestLifecycleLock(async () => {
        requireGuestSession(current);
        const key = requireUnlockedLocalKey('guest');
        const vault = readVaultControl('guest');
        if (!vault || vault.phase !== 'active') throw new KindeCandidateBoundaryError();
        const original = await readLocal('guest');
        if (!current() || requireUnlockedLocalKey('guest') !== key || !original) {
            throw new KindeCandidateBoundaryError();
        }
        const record = original.guestKindeHandoff;
        if (!record) return { kind: 'absent' };
        if (record.guestGeneration !== session.guestSessionId
            || record.vaultEpoch !== vault.epoch
            || record.guestConsentMarker !== (session.consentMarker ?? null)) {
            throw new KindeCandidateBoundaryError();
        }
        const digest = await computeKindeGuestHandoffSourceDigest(original, record.sourceRevision);
        const latest = await readLocal('guest');
        if (!current() || requireUnlockedLocalKey('guest') !== key
            || !equal(original, latest) || !equal(vault, readVaultControl('guest'))) {
            throw new KindeCandidateBoundaryError();
        }
        return {
            kind: 'staged',
            record: { ...record },
            source: original.revision === record.stagedRevision
                && digest === record.sourceDigest ? 'intact' : 'changed-requires-new-choice',
        };
    });
}

/**
 * Persist ONLY a pre-cutover witness in the existing authenticated guest
 * envelope. The server verifies OAuth reservation and independent account
 * consent before any local write. The Web Lock and synchronous IDB callback
 * recheck the same guest, vault, intent, browser-session cookie and source.
 *
 * The business state, guest legal consent and journal are NOT copied to the
 * Kinde owner. This step performs no owner switch, D1 mutation or ACK.
 * A lost response leaves the encrypted marker for explicit observation and
 * recovery while the original guest generation is still active.
 */
export async function stageKindeGuestTransferHandoff({
    intent, source, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    intent: KindeGuestTransferIntent;
    source: KindeGuestTransferSource;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<Readonly<GuestKindeHandoffRecord>> {
    // Registration intent alone cannot prove that Kinde created a new identity.
    // The destination still requires independent pristine D1 causal-history checks.
    if (intent.mode !== 'register') throw new KindeCandidateBoundaryError();
    const session = captureSession();
    const localCurrent = () => stillCurrent() && session.owner === 'guest'
        && session.guestSessionId === source?.witness.guestGeneration
        && session.consentMarker === source?.witness.guestConsentMarker
        && isCurrentSession(session) && isActiveGuestSession();
    const fence = captureKindeCandidateSessionFence({ stillCurrent: localCurrent, browserCookies });
    requireGuestSession(fence.stillCurrent);
    const observed = await inspectKindeGuestTransferAccountPreflight({
        intent, source, stillCurrent: fence.stillCurrent, send, browserCookies,
    });
    requireGuestSession(fence.stillCurrent);
    if (observed.reservationId !== intent.id
        || !equal(intent.source, source.witness)) throw new KindeCandidateBoundaryError();

    if (!Number.isSafeInteger(source.witness.sourceRevision + 1)) {
        throw new KindeCandidateBoundaryError();
    }
    const captured = await readLocal('guest');
    requireGuestSession(fence.stillCurrent);
    if (!captured || captured.revision !== source.witness.sourceRevision
        || !equal(withoutGuestConsent(captured.data), source.data)) {
        throw new KindeCandidateBoundaryError();
    }
    assertKindeGuestTransferEnvelopeReady(captured);
    const digest = await computeKindeGuestHandoffSourceDigest(captured);
    requireGuestSession(fence.stillCurrent);
    const marker: GuestKindeHandoffRecord = {
        format: 1,
        intentId: intent.id,
        guestGeneration: source.witness.guestGeneration,
        vaultEpoch: source.witness.vaultEpoch,
        guestConsentMarker: source.witness.guestConsentMarker,
        sourceRevision: source.witness.sourceRevision,
        stagedRevision: source.witness.sourceRevision + 1,
        sourceDigest: digest,
        targetUid: observed.principal.uid,
        fenceEpoch: observed.principal.fenceEpoch,
        consentRevision: observed.principal.healthConsentRevision,
        capturedAt: new Date().toISOString(),
    };

    await withGuestLifecycleLock(async () => {
        requireGuestSession(fence.stillCurrent);
        const key = requireUnlockedLocalKey('guest');
        const vault = readVaultControl('guest');
        if (!vault || vault.phase !== 'active'
            || vault.epoch !== source.witness.vaultEpoch) throw new KindeCandidateBoundaryError();

        await updateArchiveRecord<LocalEnvelope>('guest', raw => {
            requireGuestSession(fence.stillCurrent);
            if (requireUnlockedLocalKey('guest') !== key
                || !equal(vault, readVaultControl('guest'))) throw new KindeCandidateBoundaryError();
            const reservation = readKindeGuestTransferIntentForOwnTab();
            if (!reservation || !equal(reservation, intent)) throw new KindeCandidateBoundaryError();
            const local = validateLocalEnvelope(raw, 'guest');
            if (!local || !equal(local, captured)
                || local.revision !== source.witness.sourceRevision
                || !equal(withoutGuestConsent(local.data), source.data)) {
                throw new Error('Dati guest modificati: preparazione sospesa senza perdita.');
            }
            assertKindeGuestTransferEnvelopeReady(local);
            return { ...local, revision: marker.stagedRevision, guestKindeHandoff: marker };
        });
    });

    // An outcome lost between IDB commit and return must remain recoverable.
    // An obsolete session cannot claim it as a valid grant after the commit.
    requireGuestSession(fence.stillCurrent);
    const saved = await readLocal('guest');
    if (!fence.stillCurrent() || !saved
        || !equal(saved.guestKindeHandoff, marker)) throw new KindeCandidateBoundaryError();
    return { ...marker };
}

/**
 * An explicit cancellation retires ONLY the guest-vault handoff observation.
 * It never changes the OAuth session/reservation, business data, sync journal,
 * D1 state or guest activation flag. A crash during this IDB transaction
 * leaves either the intact marker or the fully retired marker, not a half-copy.
 */
export async function retireStagedKindeGuestHandoffExplicitly(
    expectedIntentId: string,
    stillCurrent: () => boolean = () => true,
): Promise<void> {
    if (!/^[0-9a-f]{32}$/.test(expectedIntentId)) throw new KindeCandidateBoundaryError();
    const session = captureSession();
    const current = () => stillCurrent() && session.owner === 'guest'
        && isCurrentSession(session) && isActiveGuestSession();
    requireGuestSession(current);
    await withGuestLifecycleLock(async () => {
        requireGuestSession(current);
        const key = requireUnlockedLocalKey('guest');
        const vault = readVaultControl('guest');
        if (!vault || vault.phase !== 'active') throw new KindeCandidateBoundaryError();
        const original = await readLocal('guest');
        const prior = original?.guestKindeHandoff;
        if (!prior || prior.intentId !== expectedIntentId) throw new KindeCandidateBoundaryError();
        // Both account escrow creation and guest marker retirement hold the
        // guest lifecycle Web Lock. Never make an owner-encrypted health copy
        // unreachable by retiring its only guest-side provenance first.
        const otherCopy = await get<unknown>(guestKindeAccountEscrowStorageKey(
            userOwner(prior.targetUid),
        ));
        if (otherCopy !== undefined) {
            throw new Error('Escrow cifrato Kinde ancora presente: annullarlo prima del marker guest.');
        }
        await updateArchiveRecord<LocalEnvelope>('guest', raw => {
            requireGuestSession(current);
            if (requireUnlockedLocalKey('guest') !== key
                || !equal(vault, readVaultControl('guest'))) throw new KindeCandidateBoundaryError();
            const local = validateLocalEnvelope(raw, 'guest');
            const witness = local?.guestKindeHandoff;
            if (!local || !witness || witness.intentId !== expectedIntentId
                || witness.guestGeneration !== session.guestSessionId
                || witness.guestConsentMarker !== (session.consentMarker ?? null)
                || witness.vaultEpoch !== vault.epoch
                || witness.targetUid !== prior.targetUid
                || !Number.isSafeInteger(local.revision + 1)) throw new KindeCandidateBoundaryError();
            return { ...local, revision: local.revision + 1, guestKindeHandoff: undefined };
        }, { guestHandoffRetirementIntentId: expectedIntentId });
        // A stale caller cannot report a successful retirement after a
        // competing tab has replaced the guest realm during IDB completion.
        requireGuestSession(current);
    });
}
