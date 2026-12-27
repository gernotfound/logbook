import { describe, expect, it } from 'vitest';
import {
    CloudCiphertextError, OnlineDocumentCapacityError, openOnlineCloudDocument, sealOnlineCloudDocument, type SealedOnlineCloudDocument,
} from '../../../src/lib/sync/cloudDocumentCipher';
import { decodeBase64url, encodeBase64url } from '../../../src/lib/sync/base64url';

const key = new Uint8Array(32).fill(7);
const uid = 'k_' + 'C'.repeat(43);
const path = 'history_months/2026-12';
const business = { w1: { id: 'w1', date: '2026-12-10', note: 'però ✓', sets: [1, null, true] } };
const seal = () => sealOnlineCloudDocument(key, uid, path, business, 8, 1);
const flip = (text: string) => { const bytes = decodeBase64url(text)!.slice(); bytes[0] ^= 1; return encodeBase64url(bytes); };

describe('sealed account document', () => {
    it('returns exactly what was sealed, without showing it, and never repeats the bytes', () => {
        const sealed = seal();
        expect(openOnlineCloudDocument(key, uid, path, structuredClone(sealed), 8, 1)).toEqual(business);
        // Values too long to appear by chance in the random base64url text, unlike a two-letter id.
        const visible = JSON.stringify(sealed);
        for (const secret of [business.w1.date, business.w1.note]) expect(visible).not.toContain(secret);
        expect(seal()._sealed.nonce).not.toBe(sealed._sealed.nonce);
    });

    it.each<[string, Partial<{ key: Uint8Array; uid: string; path: string; revision: number; consent: number }>]>([
        ['key', { key: new Uint8Array(32).fill(8) }], ['account', { uid: 'k_' + 'D'.repeat(43) }],
        ['month', { path: 'history_months/2026-11' }], ['collection', { path: 'nutrition_months/2026-12' }],
        ['revision', { revision: 9 }], ['consent', { consent: 3 }],
    ])('does not open with another %s, even if the visible label is changed to match', (_name, other) => {
        const target = { key, uid, path, revision: 8, consent: 1, ...other };
        const sealed = seal();
        const relabelled = { ...sealed, _sync: { ...sealed._sync, revision: target.revision, consentRevision: target.consent } };
        for (const raw of [sealed, relabelled]) {
            expect(() => openOnlineCloudDocument(target.key, target.uid, target.path, raw, target.revision, target.consent)).toThrow(CloudCiphertextError);
        }
    });

    it.each<[string, (sealed: SealedOnlineCloudDocument) => unknown]>([
        ['an extra field', sealed => ({ ...sealed, w1: {} })],
        ['another data version', sealed => ({ ...sealed, _schemaVersion: 99 })],
        ['another protocol', sealed => ({ ...sealed, _sync: { ...sealed._sync, protocolVersion: 3 } })],
        ['an extra label', sealed => ({ ...sealed, _sync: { ...sealed._sync, actor: 'x' } })],
        ['another format', sealed => ({ ...sealed, _sealed: { ...sealed._sealed, format: 'other' } })],
        ['another cipher version', sealed => ({ ...sealed, _sealed: { ...sealed._sealed, version: 1 } })],
        ['a changed nonce', sealed => ({ ...sealed, _sealed: { ...sealed._sealed, nonce: flip(sealed._sealed.nonce) } })],
        ['a short nonce', sealed => ({ ...sealed, _sealed: { ...sealed._sealed, nonce: 'AAAA' } })],
        ['changed content', sealed => ({ ...sealed, _sealed: { ...sealed._sealed, ciphertext: flip(sealed._sealed.ciphertext) } })],
        ['cut content', sealed => ({ ...sealed, _sealed: { ...sealed._sealed, ciphertext: 'AAAA' } })],
        ['unreadable content', sealed => ({ ...sealed, _sealed: { ...sealed._sealed, ciphertext: 'not base64!' } })],
        ['content of another type', sealed => ({ ...sealed, _sealed: { ...sealed._sealed, ciphertext: 5 } })],
        ['nothing', () => null],
    ])('refuses %s', (_name, damage) => {
        expect(() => openOnlineCloudDocument(key, uid, path, damage(seal()), 8, 1)).toThrow(CloudCiphertextError);
    });

    it('seals only a known place, a valid revision and plain data', () => {
        const attempt = (change: Partial<{ key: Uint8Array; uid: string; path: string; business: object; revision: number; consent: number }>) => {
            const value = { key, uid, path, business, revision: 8, consent: 1, ...change };
            return () => sealOnlineCloudDocument(value.key, value.uid, value.path, value.business as typeof business, value.revision, value.consent);
        };
        for (const change of [
            { key: new Uint8Array(16) }, { uid: '' }, { uid: 'a/b' }, { uid: 'x'.repeat(129) },
            { path: 'history_months/2026-13' }, { path: 'other/2026-12' }, { path: path + '/x' }, { path: '/' + path },
            { revision: 0 }, { revision: 1.5 }, { consent: 0 }, { consent: 2 },
            { business: [] }, { business: { _sync: {} } }, { business: { _sealed: {} } }, { business: { _schemaVersion: 1 } },
            { business: { w1: { value: Number.NaN } } }, { business: { w1: new Date() } },
        ]) expect(attempt(change)).toThrow(CloudCiphertextError);
        expect(attempt({ path: '' })).not.toThrow();
        expect(attempt({ business: { w1: 'x'.repeat(1024 * 1024) } })).toThrow(OnlineDocumentCapacityError);
    });
});
