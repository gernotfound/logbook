import { describe, expect, it } from 'vitest';
import type { GuestKindeAccountEscrowRecord } from './guestKindeAccountEscrowRecord';
import {
    emptyRegistrationForEscrow, parseGuestKindeEmptyRegistrationRecord,
    sameEmptyRegistrationSource,
} from './guestKindeEmptyRegistrationRecord';

const UID = 'k_' + 'A'.repeat(43);
const OWNER = 'user:' + UID;
const escrow = {
    format: 2,
    owner: OWNER, uid: UID,
    guestCiphertextDigest: 'a'.repeat(64),
    handoff: {
        format: 1, targetUid: UID, intentId: 'b'.repeat(32),
        guestGeneration: 'c'.repeat(32), sourceDigest: 'd'.repeat(64),
        consentRevision: 1, fenceEpoch: 5,
    },
    data: {},
    writtenAt: new Date().toISOString(),
} as GuestKindeAccountEscrowRecord;

describe('empty Kinde registration: independent local witness, never a D1 receipt', () => {
    it('records only the original guest identity/source and preserves the no-import distinction', () => {
        const marker = emptyRegistrationForEscrow(escrow);
        expect(parseGuestKindeEmptyRegistrationRecord(marker, OWNER)).toEqual(marker);
        expect(sameEmptyRegistrationSource(marker, escrow)).toBe(true);
        expect(marker).not.toHaveProperty('batchId');
        expect(marker).not.toHaveProperty('d1Revision');
        expect(marker).not.toHaveProperty('documentCount');
        expect(marker).not.toHaveProperty('lastSeq');
    });

    it('rejects a foreign owner, changed source, invalid consent and forged receipt fields', () => {
        const marker = emptyRegistrationForEscrow(escrow);
        expect(() => parseGuestKindeEmptyRegistrationRecord(marker, 'user:k_' + 'B'.repeat(43))).toThrow();
        expect(sameEmptyRegistrationSource(marker, {
            ...escrow, guestCiphertextDigest: 'e'.repeat(64),
        })).toBe(false);
        expect(sameEmptyRegistrationSource(marker, {
            ...escrow, handoff: { ...escrow.handoff, intentId: 'e'.repeat(32) },
        })).toBe(false);
        expect(() => parseGuestKindeEmptyRegistrationRecord({
            ...marker, consentRevision: 0,
        }, OWNER)).toThrow();
        expect(() => parseGuestKindeEmptyRegistrationRecord({
            ...marker, batchId: 'fake-ack',
        }, OWNER)).toThrow();
        expect(() => parseGuestKindeEmptyRegistrationRecord({
            ...marker, guestCiphertextDigest: 'not-a-hash',
        }, OWNER)).toThrow();
    });
});
