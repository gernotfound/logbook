import { describe, expect, it } from 'vitest';
import { LEGAL_VERSIONS } from '../legalVersions';
import { UserDataSchema } from '../schema';
import { CURRENT_DATA_SCHEMA, CURRENT_LOCAL_ENVELOPE, CURRENT_SYNC_PROTOCOL } from '../schemaEvolution';
import type { UserData } from '../../types';
import { validateLocalEnvelope, type LocalEnvelope } from '../sync/localEnvelopeValidation';
import { userOwner } from '../sync/owner';
import { KindeCandidateBoundaryError, type KindeCandidateAccess } from './kindeCandidateClient';
import type { KindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import { inspectKindeGuestTransferCollision } from './kindeCandidateGuestTransferCollision';

const UID = 'k_' + 'A'.repeat(43);
const owner = userOwner(UID);
const consent = {
    hasAcceptedTerms: true,
    hasAcceptedHealthData: true,
    acceptedAt: '2026-12-03T10:00:00.000Z',
    privacyVersion: LEGAL_VERSIONS.privacy,
    termsVersion: LEGAL_VERSIONS.terms,
};

const access = (): Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }> => ({
    kind: 'consent-confirmed',
    principal: { uid: UID, fenceEpoch: 1, healthConsentRevision: 1 },
    legalConsent: { ...consent },
});

const account = (): LocalEnvelope => {
    const data = UserDataSchema.parse({ legalConsent: consent }) as UserData;
    const raw = {
        version: CURRENT_LOCAL_ENVELOPE,
        dataSchemaVersion: CURRENT_DATA_SCHEMA,
        syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
        owner, actorId: 'account-actor', actorSeq: 0, clock: {},
        data, baseline: structuredClone(data),
        completeMonths: [], pending: [], syncMetaByDocument: {},
        replica: null, revision: 0, consentRevision: 1,
    };
    const validated = validateLocalEnvelope(raw, owner);
    if (!validated) throw new Error('Expected authenticated-vault fixture');
    return validated;
};

const guest = (data: UserData = UserDataSchema.parse({
    profile: { height: '183' },
}) as UserData): KindeGuestTransferSource => ({
    kind: 'source-observed',
    witness: {
        guestGeneration: 'a'.repeat(32),
        sourceRevision: 1,
        vaultEpoch: 'b'.repeat(32),
        guestConsentMarker: null,
    },
    data,
});

describe('candidate guest→Kinde read-only conflict admission', () => {
    it('observes an empty account without creating a merge, authorization or D1 ACK', () => {
        const source = guest();
        const destination = account();
        const beforeSource = structuredClone(source);
        const beforeDestination = structuredClone(destination);
        expect(inspectKindeGuestTransferCollision({
            source, account: destination, access: access(),
        })).toEqual({ kind: 'empty-account-observed' });
        expect(source).toEqual(beforeSource);
        expect(destination).toEqual(beforeDestination);
        expect(destination.pending).toEqual([]);
        expect(destination.replica).toBeNull();
    });

    it('never applies guest-first overwrite to an existing account record', () => {
        const destination = account();
        destination.data.profile = { ...(destination.data.profile ?? {}), height: '177' };
        expect(inspectKindeGuestTransferCollision({
            source: guest(), account: destination, access: access(),
        })).toEqual({ kind: 'account-data-requires-choice' });
        expect(destination.data.profile?.height).toBe('177');
    });

    it('rejects concurrent account recovery evidence even when its visible data is empty', () => {
        for (const changed of [
            { cloudIntegrityFence: 'unverified-checkpoint' },
            { lastWorkoutDeviceIntent: { generation: 'c'.repeat(32),
                sequence: 1, intentId: 'd'.repeat(32) } },
        ]) {
            const destination = account();
            Object.assign(destination, changed);
            expect(inspectKindeGuestTransferCollision({
                source: guest(), account: destination, access: access(),
            })).toEqual({ kind: 'account-recovery-required' });
            expect(destination.data.profile).toEqual({});
        }
    });

    it('distinguishes an empty guest from a clean account without inventing a transfer', () => {
        const emptyGuest = guest(UserDataSchema.parse({}) as UserData);
        expect(inspectKindeGuestTransferCollision({
            source: emptyGuest, account: account(), access: access(),
        })).toEqual({ kind: 'guest-has-no-business' });
    });

    it('refuses to reinterpret an unresolved guest nutrition choice as a plain snapshot', () => {
        const data = UserDataSchema.parse({
            nutritionPlanning: { notes: 'Piano ospite da risolvere' },
        }) as UserData;
        data.pendingConflicts = { nutritionPlanning: data.nutritionPlanning };
        expect(() => inspectKindeGuestTransferCollision({
            source: guest(data), account: account(), access: access(),
        })).toThrow(KindeCandidateBoundaryError);
    });

    it('requires independently attested account owner, revision and legal consent', () => {
        for (const mismatch of ['owner', 'revision', 'legal'] as const) {
            const destination = account();
            if (mismatch === 'owner') destination.owner = userOwner('k_' + 'B'.repeat(43));
            if (mismatch === 'revision') destination.consentRevision = 2;
            if (mismatch === 'legal') destination.data.legalConsent = undefined;
            expect(() => inspectKindeGuestTransferCollision({
                source: guest(), account: destination, access: access(),
            })).toThrow(KindeCandidateBoundaryError);
        }
    });
});
