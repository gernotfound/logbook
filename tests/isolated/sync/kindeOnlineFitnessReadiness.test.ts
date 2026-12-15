import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { get } from 'idb-keyval';
import { uid, owner, principal, firstPartySession, bootstrapMocks } from './kindeOwnerBootstrapFixture';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { hashSessionSecret } from '../../../cloudflare/auth/session-gate.mjs';
import { withKindeOnlineFitnessReadiness } from '../../../src/lib/auth/kindeOnlineFitnessReadiness';
import { isVaultUnlocked } from '../../../src/lib/sync/secureArchiveSession';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';

const schema = readFileSync(new URL('../../../cloudflare/api/online-session/schema.sql', import.meta.url), 'utf8');
type Fixture = Awaited<ReturnType<typeof createCloudKeyHttpFixture>>;

async function switched(f: Fixture) {
    await f.consent(uid);
    f.sqlite.exec(schema);
    expect((await f.call(uid, '/v1/cloud-key/sync')).response.status).toBe(200);
    const session = f.sessions.get(uid);
    const result = await f.call(uid, '/v1/sync/online/convert/finish', { body: {
        conversionId: '0123456789abcdef0123456789abcdef', expectedRevision: 0,
        expectedFenceEpoch: 1, consentRevision: 1, expectedRecoveryGeneration: 2,
        sessionWitness: await hashSessionSecret(session.csrf), documentCount: 0,
    } });
    expect(result.response.status).toBe(200);
    expect(result.body.outcome).toBe('committed');
}

describe('authenticated online readiness, before runtime integration', () => {
    it('opens a real switched D1 owner through the first-party boundary, without replica enrollment', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => {
                paths.push(path); return response;
            });
            let grant: (() => boolean) | undefined;
            const result = await withKindeOnlineFitnessReadiness({ ...client, expected: principal }, async ready => {
                expect(ready.owner).toBe(owner);
                expect(ready.access.recoveryGeneration).toBe(2);
                expect(ready.snapshot.revision).toBe(1);
                expect(ready.snapshot.recoveryCount).toBe(0);
                expect(ready.snapshot.data.legalConsent).toEqual(ready.access.legalConsent);
                expect(isVaultUnlocked(owner)).toBe(true);
                expect(authenticatedIdentitySource.hasReader()).toBe(false);
                grant = ready.isCurrent;
                return ready.snapshot.revision;
            });
            expect(result).toEqual({ kind: 'ready', value: 1 });
            expect(grant?.()).toBe(false);
            expect(isVaultUnlocked(owner)).toBe(false);
            expect(f.count('sync_replicas', uid)).toBe(0);
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            expect(paths).toContain('/v1/sync/online/page');
            expect(paths.some(path => path.includes('/replica/'))).toBe(false);
            expect(bootstrapMocks.claimSource.claim).not.toHaveBeenCalled();
        } finally { f.close(); }
    });

    it('does not switch a P3 owner or fabricate an empty V6 archive on denial', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await f.consent(uid);
            f.sqlite.exec(schema);
            const client = firstPartySession(f, (_path, _init, response) => response);
            const visit = vi.fn();
            await expect(withKindeOnlineFitnessReadiness({ ...client, expected: principal }, visit)).rejects.toThrow();
            expect(visit).not.toHaveBeenCalled();
            expect(await get('logbook:v2:' + owner)).toBeUndefined();
            expect(f.count('online_conversion_receipts', uid)).toBe(0);
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally { f.close(); }
    });

    it('does not publish the snapshot if the session changes during the final proof', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switched(f);
            let current = true;
            let proofs = 0;
            const client = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/consent/status' && ++proofs === 2) current = false;
                return response;
            });
            const visit = vi.fn();
            await expect(withKindeOnlineFitnessReadiness({
                ...client, expected: principal, stillCurrent: () => current,
            }, visit)).rejects.toThrow();
            expect(visit).not.toHaveBeenCalled();
            expect(await get('logbook:v2:' + owner)).toMatch(/^tlb-sealed:v1:/);
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally { f.close(); }
    });
});
