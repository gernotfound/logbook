import { beforeEach, describe, expect, it } from 'vitest';
import { clear, get, set } from 'idb-keyval';
import { LocalCiphertextError, sealLocalJson } from './secureArchiveCipher';
import {
    inspectGuestKindeSourceCiphertextStatus,
    readGuestKindeSourceCiphertextDigest,
} from './guestKindeSourceCiphertext';

const GUEST_KEY = 'logbook:v2:guest';
const WITHDRAWAL_KEY = 'logbook:v2:guest:health-consent-withdrawal';
const key = Uint8Array.from({ length: 32 }, (_, index) => index);

function sealedGuest(value: string): string {
    return sealLocalJson(key, 'guest', GUEST_KEY, { profile: { height: value } });
}

beforeEach(async () => {
    await clear();
    localStorage.clear();
});

describe('guest→Kinde account-side ciphertext observation (no guest key opening)', () => {
    it('matches the original digest against stable framed ciphertext without writing', async () => {
        const original = sealedGuest('175');
        await set(GUEST_KEY, original);
        const digest = await readGuestKindeSourceCiphertextDigest();
        expect(await inspectGuestKindeSourceCiphertextStatus(digest, () => true)).toBe('intact');
        expect(await get(GUEST_KEY)).toBe(original);
    });

    it('reports only a stable well-formed ciphertext difference, not successful import', async () => {
        const original = sealedGuest('175');
        await set(GUEST_KEY, original);
        const digest = await readGuestKindeSourceCiphertextDigest();
        const changed = sealedGuest('179');
        await set(GUEST_KEY, changed);
        expect(await inspectGuestKindeSourceCiphertextStatus(digest, () => true))
            .toBe('changed-requires-new-choice');
        expect(await get(GUEST_KEY)).toBe(changed);
    });

    it('reports a missing guest archive separately from a ciphertext edit', async () => {
        const original = sealedGuest('175');
        await set(GUEST_KEY, original);
        const digest = await readGuestKindeSourceCiphertextDigest();
        await clear();
        expect(await inspectGuestKindeSourceCiphertextStatus(digest, () => true)).toBe('absent');
        expect(await get(GUEST_KEY)).toBeUndefined();
    });

    it.each([
        ['plaintext', '{"profile":{"height":"179"}}'],
        ['unknown format', 'tlb-sealed:v2:not-encrypted'],
        ['broken payload', 'tlb-sealed:v1:bad'],
        ['invalid nonce', 'tlb-sealed:v1:invalid.*'],
        ['invalid authentication tag', 'tlb-sealed:v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.AA'],
        ['noncanonical base64url', 'tlb-sealed:v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.' + 'A'.repeat(22) + 'B'],
    ] as const)('rejects %s without classifying data corruption as an edit', async (_label, payload) => {
        const original = sealedGuest('175');
        await set(GUEST_KEY, original);
        const digest = await readGuestKindeSourceCiphertextDigest();
        await clear();
        if (payload !== undefined) await set(GUEST_KEY, payload);
        await expect(inspectGuestKindeSourceCiphertextStatus(digest, () => true))
            .rejects.toBeInstanceOf(LocalCiphertextError);
        expect(await get(GUEST_KEY)).toBe(payload);
    });

    it('does not classify a revoked or unavailable guest consent as a change', async () => {
        const original = sealedGuest('175');
        await set(GUEST_KEY, original);
        const digest = await readGuestKindeSourceCiphertextDigest();
        localStorage.setItem(WITHDRAWAL_KEY, 'withdrawn');
        await expect(inspectGuestKindeSourceCiphertextStatus(digest, () => true))
            .rejects.toThrow(/non verificabile/);
        expect(await get(GUEST_KEY)).toBe(original);
    });

    it('rejects a stale account lease after reading the first digest', async () => {
        const original = sealedGuest('175');
        await set(GUEST_KEY, original);
        const digest = await readGuestKindeSourceCiphertextDigest();
        let checks = 0;
        await expect(inspectGuestKindeSourceCiphertextStatus(digest, () => ++checks < 2))
            .rejects.toThrow();
        expect(await get(GUEST_KEY)).toBe(original);
    });

    it('refuses an invalid escrow fingerprint before touching the archive', async () => {
        const original = sealedGuest('175');
        await set(GUEST_KEY, original);
        await expect(inspectGuestKindeSourceCiphertextStatus('invalid', () => true))
            .rejects.toThrow(/non verificabile/);
        expect(await get(GUEST_KEY)).toBe(original);
    });
});
