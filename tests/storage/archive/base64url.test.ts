import { describe, expect, it } from 'vitest';
import { decodeBase64url, encodeBase64url } from '../../../src/lib/sync/base64url';

// Buffer is an implementation independent from the browser btoa/atob pair.
const reference = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const sample = (length: number) => Uint8Array.from({ length }, (_, index) => (index * 167 + 13) % 256);

describe('base64url codec', () => {
    it('matches an independent encoder on every remainder and across chunk boundaries', () => {
        for (const length of [1, 2, 3, 4, 5, 255, 256, 16383, 16384, 16385, 32769, 100_000]) {
            const bytes = sample(length);
            const encoded = encodeBase64url(bytes);
            expect(encoded).toBe(reference(bytes));
            expect(Buffer.from(decodeBase64url(encoded)!).equals(Buffer.from(bytes))).toBe(true);
        }
    });

    it('accepts exactly one encoding for every possible final quantum', () => {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
        let accepted = 0;
        for (const first of alphabet) for (const second of alphabet) {
            for (const tail of [first + second, 'A' + first + second]) {
                const value = 'AAAA' + tail;
                const bytes = decodeBase64url(value);
                expect(bytes !== null).toBe(reference(Buffer.from(value, 'base64url')) === value);
                if (bytes) accepted++;
            }
        }
        // One byte has 256 encodings; two bytes starting with six zero bits have 1024.
        expect(accepted).toBe(256 + 1024);
    });

    it('rejects empty, padded, standard-alphabet, whitespace and impossible lengths', () => {
        for (const value of ['', 'AA==', 'AA+A', 'AA/A', 'AAA\n', ' AAA', 'AAAAA', 'AÀAA']) {
            expect(decodeBase64url(value)).toBeNull();
        }
    });
});
