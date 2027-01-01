import { describe, expect, it, vi } from 'vitest';
import { hashSessionSecret } from '../../../cloudflare/auth/session-gate.mjs';
import { sealOnlineCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';
import { firstPartySession, owner, principal, uid } from './kindeOnlineAccountFixture';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import { prepareKindeCandidateRightsJson } from '../../../src/lib/auth/kindeCandidateRightsExport';
import { createKindeCandidateRightsScan } from '../../../src/lib/auth/kindeCandidateRightsScan';
import { isVaultUnlocked } from '../../../src/lib/sync/secureArchiveSession';

const noStore = { headers: { 'Cache-Control': 'no-store' } };
const paths = ['', ...Array.from({ length: 8 }, (_, i) =>
    `nutrition_months/2026-${String(i + 1).padStart(2, '0')}`)];
const page = (selected: string[], complete: boolean) => ({
    revision: 2, fenceEpoch: 1, consentRevision: 1, recoveryGeneration: 2, writeProtocol: 4, complete,
    nextAfter: complete ? null : selected.at(-1),
    documents: selected.map(path => ({ path, revision: 2, document: { _sealed: {} } })),
});
const first = page(paths.slice(0, 8), false);
const last = page(paths.slice(8), true);

const scanPages = (...pages: unknown[]) => {
    let index = 0;
    const send = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        Response.json(pages[index++], noStore));
    return { send, scan: (budget?: number) =>
        createKindeCandidateRightsScan(send as typeof fetch, budget).scanAll('test-csrf') };
};

describe('Kinde rights export after withdrawal', () => {
    it('exports surviving ciphertext using rights only and rejects altered or replaced sessions', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const issued = await fixture.call(uid, '/v1/cloud-key/sync');
            expect(issued.response.status).toBe(200);
            const key = new Uint8Array(Buffer.from(issued.body.key, 'base64'));
            try {
                const sessionWitness = await hashSessionSecret(fixture.sessions.get(uid).csrf);
                const scope = { expectedFenceEpoch: 1, consentRevision: 1, expectedRecoveryGeneration: 2, sessionWitness };
                expect((await fixture.call(uid, '/v1/sync/online/convert/finish', { body: {
                    ...scope, conversionId: 'rights-conversion-01', expectedRevision: 0, documentCount: 0,
                } })).response.status).toBe(200);
                expect((await fixture.call(uid, '/v1/sync/online/commit', { body: {
                    ...scope, batchId: 'rights-online-batch01', expectedRevision: 1, documents: [
                        { path: '', document: sealOnlineCloudDocument(key, uid, '', { profile: { height: '193' } }, 2, 1) },
                    ],
                } })).response.status).toBe(200);
            } finally { key.fill(0); }
            await fixture.withdraw(uid);

            const observed: string[] = [];
            const exported = await prepareKindeCandidateRightsJson({
                ...firstPartySession(fixture, (path, _init, response) => { observed.push(path); return response; }),
                expected: principal,
            });
            expect(exported.filename).toMatch(/^thelogbook_diritti_cloud_\d{4}-\d{2}-\d{2}\.json$/);
            expect(exported.documentCount).toBe(1);
            expect(JSON.parse(exported.json)).toMatchObject({
                format: 'thelogbook-cloud-rights-export', type: 'rights-only', owner,
                cloud: { consentRevision: 1, fenceEpoch: 1 },
                coverage: {
                    scope: 'cloud-documents-still-readable', completeness: 'not-proven-after-withdrawal',
                    includesDeviceData: false, includesPendingJournal: false,
                    includesDeviceDrafts: false, restorableBackup: false,
                },
                documents: [{ path: '', dataSchemaVersion: 1, business: { profile: { height: '193' } },
                    sync: { protocolVersion: 4, revision: 2, consentRevision: 1 } }],
            });
            expect(observed).toContain('/v1/rights/scan');
            expect(observed.some(path => path.startsWith('/v1/sync/'))).toBe(false);
            expect(observed).not.toContain('/v1/cloud-key/sync');
            expect(isVaultUnlocked(owner)).toBe(false);

            for (const alter of [
                (document: any) => { document.revision = 1; },
                (document: any) => {
                    const sealed = document.document._sealed;
                    sealed.ciphertext = (sealed.ciphertext[0] === 'A' ? 'B' : 'A') + sealed.ciphertext.slice(1);
                },
            ]) {
                const corrupted = firstPartySession(fixture, async (path, _init, response) => {
                    if (path !== '/v1/rights/scan') return response;
                    const body = await response.json();
                    alter(body.documents[0]);
                    return Response.json(body, noStore);
                });
                await expect(prepareKindeCandidateRightsJson({ ...corrupted, expected: principal })).rejects.toThrow();
            }

            let current = true;
            const replaced = firstPartySession(fixture, (path, _init, response) => {
                if (path === '/v1/rights/scan') current = false;
                return response;
            });
            await expect(prepareKindeCandidateRightsJson({
                ...replaced, expected: principal, stillCurrent: () => current,
            })).rejects.toThrow();
            expect(fixture.count('online_sync_receipts', uid)).toBe(1);
            expect(fixture.count('health_erasure_jobs', uid)).toBe(1);
        } finally { fixture.close(); }
    });

    it('collects every page of one revision through the rights endpoint only', async () => {
        const { send, scan } = scanPages(first, last);
        await expect(scan()).resolves.toEqual({
            revision: 2, fenceEpoch: 1, consentRevision: 1, recoveryGeneration: 2,
            documents: [...first.documents, ...last.documents],
        });
        expect(send).toHaveBeenCalledTimes(2);
        for (const [url, init] of send.mock.calls) {
            expect(url).toBe('/v1/rights/scan');
            expect(init).toMatchObject({
                method: 'POST', credentials: 'include', mode: 'same-origin', cache: 'no-store', redirect: 'error',
            });
            expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe('test-csrf');
        }
        expect(JSON.parse(send.mock.calls[1]?.[1]?.body as string)).toEqual({ after: paths[7], expectedRevision: 2 });
    });

    it.each([
        ['an older protocol', { ...last, writeProtocol: 3 }],
        ['a missing protocol', { ...last, writeProtocol: undefined }],
        ['another Recovery generation', { ...last, recoveryGeneration: 4 }],
        ['a missing Recovery generation', { ...last, recoveryGeneration: undefined }],
        ['another revision', { ...last, revision: 3 }],
        ['another session epoch', { ...last, fenceEpoch: 6 }],
        ['another consent', { ...last, consentRevision: 2 }],
        ['a repeated document', { ...last, documents: [first.documents[7]] }],
        ['an incomplete empty page', { ...last, complete: false, nextAfter: paths[7], documents: [] }],
    ])('rejects a second page with %s', async (_case, changed) => {
        const { send, scan } = scanPages(first, changed);
        await expect(scan()).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('accepts the exact stored envelope budget with bounded page metadata', async () => {
        const bytes = new TextEncoder();
        const budget = [...first.documents, ...last.documents]
            .reduce((sum, item) => sum + bytes.encode(JSON.stringify(item.document)).byteLength, 0);
        const within = scanPages(first, last);
        await expect(within.scan(budget)).resolves.toMatchObject({ documents: [...first.documents, ...last.documents] });
        const bounded = scanPages(first, last);
        await expect(bounded.scan(budget - 1)).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(bounded.send).toHaveBeenCalledTimes(2);
        await expect(scanPages({ ...first, extra: 'x'.repeat(16_384) }, last).scan(budget))
            .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        const invalid = scanPages(last);
        await expect(invalid.scan(64 * 1024 * 1024 + 1)).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(invalid.send).not.toHaveBeenCalled();
    });

    it('fails closed on a missing CSRF token, unsafe cache, foreign type, oversized body and refusal', async () => {
        const empty = { ...last, documents: [] };
        const send = vi.fn(async () => Response.json(empty, noStore));
        await expect(createKindeCandidateRightsScan(send as typeof fetch).scanAll(''))
            .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(send).not.toHaveBeenCalled();
        for (const response of [
            Response.json(empty),
            new Response('external', { status: 200, headers: { 'Cache-Control': 'no-store' } }),
            new Response('{}', { headers: {
                'Content-Type': 'application/json', 'Cache-Control': 'no-store',
                'Content-Length': String(8 * 950_000 + 16_385),
            } }),
        ]) {
            await expect(createKindeCandidateRightsScan(vi.fn(async () => response) as typeof fetch)
                .scanAll('test-csrf')).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        }
        const refused = vi.fn(async () => Response.json({ error: 'snapshot-changed' }, { status: 409 }));
        await expect(createKindeCandidateRightsScan(refused as typeof fetch).scanAll('test-csrf'))
            .rejects.toMatchObject({ status: 409 });
    });
});
