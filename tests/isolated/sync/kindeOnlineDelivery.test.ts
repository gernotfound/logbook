import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clear, entries, get, setMany } from 'idb-keyval';
import { abortMarkedArchiveWrite, editBase, firstPartySession, owner, principal, serializeAccountLocks, switchedAccount, uid, type Fixture } from './kindeOnlineAccountFixture';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { issueVerifiedSession } from '../../../cloudflare/auth/session-issuer.mjs';
import { withKindeOnlineFitnessReadiness, submitKindeOnlineDomainIntent } from '../../../src/lib/auth/kindeOnlineFitnessReadiness';
import { isVaultUnlocked, lockAllVaults, unlockVaultForOwner } from '../../../src/lib/sync/secureArchiveSession';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { prepareKindeOnlinePortableBackupJson } from '../../../src/lib/auth/kindeOnlineExport';
import { deviceCopies } from './deviceCopiesFixture';
import { decodeCloudAccountKey } from '../../../src/lib/sync/cloudAccountKeyMaterial';
import { sealOnlineCloudDocument, openOnlineCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { draftRegistry } from '../../../src/lib/utils/draftRegistry';
import { requiredUpdateRecoveryRegistry } from '../../../src/lib/sync/requiredUpdateRecovery';
import { verifyKindeCandidateReload } from '../../../src/lib/sync/kindeCandidateReloadFence';
import { classifyOnlineDraftAttempt, newOnlineDraftLedger, newOnlineAttemptId, prepareOnlineDraftAttempt, settleOnlineDraftAttempt } from '../../../src/lib/sync/onlineDraftAttempt';

describe('online account: interrupted saves and replaced sessions', () => {
    beforeEach(serializeAccountLocks);

    it('blocks both reload paths when an open P4 device-only draft changes despite a readable authoritative archive', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const realm = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const food = await realm.openCustomFoodDraft();
                const opened = food.start('archive');
                food.write({ ...opened.values, name: 'Bozza da conservare', carbs: '' });
                const slot = protectedDeviceKey('draft_custom_food', owner);
                const raw = localStorage.getItem(slot)!;
                const archive = await get('logbook:v2:' + owner);
                const normalReload = () => draftRegistry.flushAll({ strict: true });
                const recoveryReload = () => requiredUpdateRecoveryRegistry.captureAll();
                expect(raw).toMatch(/^tlb-sealed:v1:/);
                expect(normalReload).not.toThrow();
                expect(recoveryReload).not.toThrow();
                expect(localStorage.getItem(slot)).toBe(raw);
                for (const damaged of [null, raw + 'tampered']) {
                    if (damaged === null) localStorage.removeItem(slot);
                    else localStorage.setItem(slot, damaged);
                    // The realm's archive-only check remains valid; the
                    // independent mounted draft check must still fail closed.
                    await expect(verifyKindeCandidateReload()).resolves.toEqual(expect.any(Number));
                    expect(normalReload).toThrow('Impossibile salvare tutte le bozze');
                    expect(recoveryReload).toThrow('Impossibile mettere al sicuro');
                    expect(localStorage.getItem(slot)).toBe(damaged);
                    expect(await get('logbook:v2:' + owner)).toBe(archive);
                    expect(f.count('online_sync_receipts', uid)).toBe(0);
                }
                localStorage.setItem(slot, raw);
                expect(normalReload).not.toThrow();
                expect(recoveryReload).not.toThrow();
                food.close();
                expect(normalReload).not.toThrow();
                expect(recoveryReload).not.toThrow();
                const resumed = await realm.openCustomFoodDraft();
                expect(resumed.initial.active?.values.name).toBe('Bozza da conservare');
                expect(localStorage.getItem(slot)).toBe(raw);
                resumed.discard();
                expect(localStorage.getItem(slot)).toBeNull();
                expect(normalReload).not.toThrow();
                expect(recoveryReload).not.toThrow();
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it('reuses the ordinary editor controllers and refreshes the same server archive', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const client = firstPartySession(f, (_path, _init, response) => response);
            const realm = await openKindeOnlineFitnessRealm({ ...client, expected: principal });
            try {
                expect(realm.snapshot()?.owner).toBe(owner);
                expect(await realm.submit({ type: 'profile.patch', patch: { height: '181' } }))
                    .toEqual({ kind: 'cloud-acknowledged' });
                const draft = await realm.openStepsDraft('2026-11-20');
                draft.write('5432');
                expect(await realm.saveStepsDraft(draft)).toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                expect(realm.snapshot()?.data).toMatchObject({
                    profile: { height: '181' }, nutrition: { '2026-11-20': { steps: 5432 } },
                });
                expect(realm.retainForeground()).toBe(true);
                expect(await realm.revalidateForeground()).toBe(true);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                expect(f.count('sync_replicas', uid)).toBe(0);
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it.each(['routine', 'steps', 'cardio'] as const)(
        'recovers a %s draft after its real IndexedDB transaction aborts following the device marker', async kind => {
            const f = await createCloudKeyHttpFixture([uid]);
            const date = '2026-11-20';
            const name = kind === 'routine' ? 'draft_routine' : 'draft:activity-' + kind + ':' + date;
            const slot = protectedDeviceKey(name, owner);
            const open = async (realm: Awaited<ReturnType<typeof openKindeOnlineFitnessRealm>>, write: boolean) => {
                if (kind === 'routine') {
                    const draft = await realm.openRoutineDraft();
                    if (write) draft.write({ name: 'Bozza dopo abort', exercises: [] });
                    return { initial: draft.initial, save: () => realm.saveRoutineDraft(draft),
                        expected: { name: 'Bozza dopo abort', submitted: false } };
                }
                if (kind === 'steps') {
                    const draft = await realm.openStepsDraft(date);
                    if (write) draft.write('7654');
                    return { initial: draft.initial, save: () => realm.saveStepsDraft(draft),
                        expected: { steps: '7654', submitted: false } };
                }
                const draft = await realm.openCardioDraft(date, null);
                if (write) draft.write({ ...draft.initial.values, modality: 'bike', durationMinutes: '35',
                    intensity: 'moderate', notes: 'Bozza dopo abort' });
                return { initial: draft.initial, save: () => realm.saveCardioDraft(draft),
                    expected: { values: { modality: 'bike', durationMinutes: '35', notes: 'Bozza dopo abort' }, submitted: false } };
            };
            try {
                await switchedAccount(f);
                const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
                const realm = await openKindeOnlineFitnessRealm(options);
                try {
                    const draft = await open(realm, true);
                    const before = localStorage.getItem(slot);
                    expect(before).toMatch(/^tlb-sealed:v1:/);
                    const fault = abortMarkedArchiveWrite(slot, before);
                    try { await expect(draft.save()).rejects.toThrow(); }
                    finally { fault.restore(); }
                    expect(fault.didAbort()).toBe(true);
                    expect(localStorage.getItem(slot)).not.toBe(before);
                    expect(f.count('online_sync_receipts', uid)).toBe(0);
                    const grant = await unlockVaultForOwner(owner);
                    try {
                        const file = await deviceCopies(owner);
                        const marked = JSON.parse(file.recovery[name]);
                        const marker = kind === 'routine' ? marked.onlineAttempt : JSON.parse(marked.values.onlineAttempt);
                        expect(marker).toMatchObject({ attemptId: expect.stringMatching(/^[a-f0-9]{32}$/), previousId: null });
                        expect(classifyOnlineDraftAttempt(file.envelope.draftAttempts, name, marker)).toBe('aborted');
                        expect(file.envelope).not.toHaveProperty('pending');
                    } finally { grant.release(); }
                } finally { realm.close(); }

                // Reopen a new realm, not the original in-memory controller.
                const restarted = await openKindeOnlineFitnessRealm(options);
                try {
                    const recovered = await open(restarted, false);
                    expect(recovered.initial).toMatchObject(recovered.expected);
                    expect(await recovered.save()).toMatchObject({
                        outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                    });
                    expect(f.count('online_sync_receipts', uid)).toBe(1);
                    const data = restarted.snapshot()?.data;
                    if (kind === 'routine') expect(data?.routines).toMatchObject([{ name: 'Bozza dopo abort' }]);
                    else if (kind === 'steps') expect(data?.nutrition?.[date]?.steps).toBe(7654);
                    else expect(data?.nutrition?.[date]?.cardioSessions).toMatchObject([{ notes: 'Bozza dopo abort' }]);
                } finally { restarted.close(); }
            } finally { f.close(); }
        },
    );

    it.each([false, true])('automatically reconciles an equivalent lost ACK, including replaced session (%s)', async replaceSession => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            let dropped = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' && response.status === 200) {
                    dropped = true; throw Error('lost commit response');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted');
                return response;
            });
            const slot = protectedDeviceKey('draft_routine', owner);
            const copies = async () => {
                const grant = await unlockVaultForOwner(owner);
                try { return await deviceCopies(owner); }
                finally { grant.release(); }
            };
            let marker: Parameters<typeof classifyOnlineDraftAttempt>[2];
            const first = await openKindeOnlineFitnessRealm({ ...lossy, expected: principal });
            try {
                const draft = await first.openRoutineDraft();
                draft.write({ name: 'Una sola scheda', exercises: [] });
                expect(await first.saveRoutineDraft(draft)).toMatchObject({
                    outcome: { kind: 'local-pending' }, draftCleared: false,
                });
                expect(dropped).toBe(true);
                marker = JSON.parse((await copies()).recovery.draft_routine).onlineAttempt;
                expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { first.close(); }
            const retained = localStorage.getItem(slot);
            if (replaceSession) {
                const issued = await issueVerifiedSession(f.db, uid);
                const cookies = issued.setCookies.map((value: string) => value.split(';')[0]).join('; ');
                const csrf = issued.setCookies[1].split(';')[0].split('=')[1];
                f.sessions.set(uid, { cookies, csrf });
                await expect(withKindeOnlineFitnessReadiness({ ...lossy, expected: principal }, async ready => ready.snapshot)).rejects.toThrow();
                expect(localStorage.getItem(slot)).toBe(retained);
            }
            const paths: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { paths.push(path); return response; }), expected: principal };
            const restarted = await openKindeOnlineFitnessRealm(options);
            try {
                // The reopened diary already contains the save, so nothing is left to resume.
                expect(localStorage.getItem(slot)).toBeNull();
                expect(classifyOnlineDraftAttempt((await copies()).envelope.draftAttempts, 'draft_routine', marker)).toBe('confirmed');
                const routine = restarted.snapshot()?.data.routines?.[0];
                expect(routine).toMatchObject({ name: 'Una sola scheda' });
                const recovered = await restarted.openRoutineDraft(routine!.id);
                expect(recovered.initial).toMatchObject({ name: 'Una sola scheda', submitted: false, editing: true });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(paths).toContain('/v1/sync/online/receipt');
                expect(paths).not.toContain('/v1/sync/online/commit');
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { restarted.close(); }
        } finally { f.close(); }
    });

    const truncatedConfirmation = () => new Response('{', {
        status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });

    it('shows a committed save when only the confirmation body is unreadable', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const commits: string[] = [];
            let truncated = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' && response.status === 200) {
                    commits.push(path);
                    if (!truncated) {
                        truncated = true;
                        return truncatedConfirmation();
                    }
                }
                return response;
            });
            const realm = await openKindeOnlineFitnessRealm({ ...lossy, expected: principal });
            try {
                const draft = await realm.openRoutineDraft();
                draft.write({ name: 'Conferma illeggibile', exercises: [] });
                expect(await realm.saveRoutineDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(realm.snapshot()?.data.routines?.[0]).toMatchObject({ name: 'Conferma illeggibile' });
                expect(truncated).toBe(true);
                expect(commits).toEqual(['/v1/sync/online/commit']);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it('reports an unreadable confirmation and receipt as unconfirmed, then shows the save once', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            let commitHidden = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' && response.status === 200 && !commitHidden) {
                    commitHidden = true;
                    return truncatedConfirmation();
                }
                // The receipt before the commit must stay readable. Every later
                // receipt on this transport is the confirmation that did not arrive.
                if (commitHidden && path === '/v1/sync/online/receipt') return truncatedConfirmation();
                return response;
            });
            const slot = protectedDeviceKey('draft_routine', owner);
            const first = await openKindeOnlineFitnessRealm({ ...lossy, expected: principal });
            try {
                const draft = await first.openRoutineDraft();
                draft.write({ name: 'Una sola scheda', exercises: [] });
                expect(await first.saveRoutineDraft(draft)).toMatchObject({
                    outcome: { kind: 'local-pending' }, draftCleared: false,
                });
                expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { first.close(); }
            const retained = localStorage.getItem(slot);
            const issued = await issueVerifiedSession(f.db, uid);
            const cookies = issued.setCookies.map((value: string) => value.split(';')[0]).join('; ');
            const csrf = issued.setCookies[1].split(';')[0].split('=')[1];
            f.sessions.set(uid, { cookies, csrf });
            await expect(openKindeOnlineFitnessRealm({ ...lossy, expected: principal })).rejects.toThrow();
            expect(localStorage.getItem(slot)).toBe(retained);
            const paths: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { paths.push(path); return response; }), expected: principal };
            const restarted = await openKindeOnlineFitnessRealm(options);
            try {
                expect(restarted.snapshot()?.data.routines?.[0]).toMatchObject({ name: 'Una sola scheda' });
                const recovered = await restarted.openRoutineDraft(restarted.snapshot()!.data.routines![0].id);
                expect(recovered.initial).toMatchObject({ name: 'Una sola scheda', submitted: false, editing: true });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(paths).toContain('/v1/sync/online/receipt');
                expect(paths).not.toContain('/v1/sync/online/commit');
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { restarted.close(); }
        } finally { f.close(); }
    });

    it.each([false, true])('classifies a historical receipt as acknowledged and shows the later online value (%s)', async divergent => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const keyResponse = await f.call(uid, '/v1/cloud-key/recovery-inspect');
            expect(keyResponse.response.status).toBe(200);
            const adk = decodeCloudAccountKey(keyResponse.body.key);
            const slot = protectedDeviceKey('draft_routine', owner);
            let captured: string | null = null;
            let advanced = false;
            const options = { ...firstPartySession(f, async (path, init, response) => {
                if (!advanced && path === '/v1/sync/online/commit' && response.status === 200) {
                    const batch = JSON.parse(String(init?.body));
                    captured = localStorage.getItem(slot);
                    const root = batch.documents.find((doc: { path: string }) => doc.path === '');
                    const business = openOnlineCloudDocument(adk, uid, '', root.document, 2, 1);
                    const routines = business.routines as Array<Record<string, unknown>>;
                    const newer = { ...business, profile: { ...business.profile as object, height: '185' },
                        ...(divergent ? { routines: routines.map(r => ({ ...r, name: 'Modifica successiva' })) } : {}) };
                    const result = await f.call(uid, '/v1/sync/online/commit', { body: {
                        batchId: 'independent-newer-head-01', sessionWitness: batch.sessionWitness,
                        expectedRevision: 2, expectedRecoveryGeneration: 2, expectedFenceEpoch: 1, consentRevision: 1,
                        documents: [{ path: '', document: sealOnlineCloudDocument(adk, uid, '', newer, 3, 1) }],
                    } });
                    expect(result.body.outcome).toBe('committed');
                    advanced = true;
                    // Independent device advanced the head after the original
                    // D1 receipt, but before its acknowledgement reached us.
                    throw Error('original response lost after newer commit');
                }
                return response;
            }), expected: principal };
            const realm = await openKindeOnlineFitnessRealm(options);
            try {
                const draft = await realm.openRoutineDraft();
                draft.write({ name: 'Originale confermato', exercises: [] });
                expect(await realm.saveRoutineDraft(draft)).toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                expect(advanced).toBe(true);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                expect(realm.snapshot()?.data).toMatchObject({ profile: { height: '185' },
                    routines: [{ name: divergent ? 'Modifica successiva' : 'Originale confermato' }] });
                expect(captured).toMatch(/^tlb-sealed:v1:/);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { realm.close(); adk.fill(0); }
        } finally { f.close(); }
    });

    it('completes an interrupted save at the next login and releases its draft', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const slot = protectedDeviceKey('draft_routine', owner);
            const first = firstPartySession(f, (_path, _init, response) => response);
            const blocked: typeof fetch = (input, init) => {
                if (String(input) === '/v1/sync/online/commit') return Promise.reject(Error('not delivered'));
                return first.send(input, init);
            };
            const realm = await openKindeOnlineFitnessRealm({ ...first, send: blocked, expected: principal });
            let id: string;
            try {
                const draft = await realm.openRoutineDraft();
                id = draft.initial.routineId;
                draft.write({ name: 'Bozza non inviata', exercises: [] });
                expect(await realm.saveRoutineDraft(draft)).toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
                expect(f.count('online_sync_receipts', uid)).toBe(0);
            } finally { realm.close(); }
            expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
            const issued = await issueVerifiedSession(f.db, uid);
            const cookies = issued.setCookies.map((value: string) => value.split(';')[0]).join('; ');
            const csrf = issued.setCookies[1].split(';')[0].split('=')[1];
            f.sessions.set(uid, { cookies, csrf });
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const reopened = await openKindeOnlineFitnessRealm(options);
            try {
                expect(reopened.snapshot()?.data.routines).toMatchObject([{ id: id!, name: 'Bozza non inviata' }]);
                const recovered = await reopened.openRoutineDraft(id!);
                expect(recovered.initial).toMatchObject({ name: 'Bozza non inviata', submitted: false });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { reopened.close(); }
        } finally { f.close(); }
    });

    it('saves an interrupted routine beside the current data when the session is replaced', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const first = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...first, expected: principal };
            // Establish a real base root before the routine intent.
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '170' } } })).toEqual({ kind: 'acknowledged' });
            const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
                ? Promise.reject(Error('not delivered')) : first.send(input, init);
            const realm = await openKindeOnlineFitnessRealm({ ...options, send: blocked });
            let id: string;
            try {
                const draft = await realm.openRoutineDraft();
                id = draft.initial.routineId;
                draft.write({ name: 'Scheda recuperata', exercises: [] });
                expect(await realm.saveRoutineDraft(draft)).toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
            } finally { realm.close(); }
            const slot = protectedDeviceKey('draft_routine', owner);
            expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((value: string) => value.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const restored = await openKindeOnlineFitnessRealm(next);
            try {
                const draft = await restored.openRoutineDraft();
                expect(draft.initial).toMatchObject({ name: '', submitted: false, editing: false });
                expect(restored.snapshot()?.data.routines).toMatchObject([{ id: id!, name: 'Scheda recuperata' }]);
                expect(restored.snapshot()?.data.profile).toMatchObject({ height: '170' });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { restored.close(); }
        } finally { f.close(); }
    });

    it('completes an unconfirmed profile save when the session is replaced', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const first = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...first, expected: principal };
            await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '170', gender: 'M' } } });
            const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
                ? Promise.reject(Error('not delivered')) : first.send(input, init);
            const realm = await openKindeOnlineFitnessRealm({ ...options, send: blocked });
            try {
                const draft = await realm.openProfileDraft();
                draft.write('height', '180');
                draft.write('gender', 'F');
                expect(await realm.saveProfileDraft(draft)).toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
            } finally { realm.close(); }
            const slot = protectedDeviceKey('draft_profile', owner);
            const bytes = localStorage.getItem(slot);
            expect(bytes).not.toBeNull();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((value: string) => value.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const complete = await openKindeOnlineFitnessRealm(next);
            try {
                expect((await complete.openProfileDraft()).initial).toEqual({ edits: {}, submitted: false });
                expect(complete.snapshot()?.data.profile).toMatchObject({ height: '180', gender: 'F' });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { complete.close(); }
        } finally { f.close(); }
    });

    it('completes the saved supplement intake and returns the other inputs to the editor when the session is replaced', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const first = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...first, expected: principal };
            const supplement = { id: 'keep-current-supp', name: 'Integratore prova', unit: 'g', portion: 2 };
            await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'supplement.upsert', supplement } });
            const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
                ? Promise.reject(Error('not delivered')) : first.send(input, init);
            const realm = await openKindeOnlineFitnessRealm({ ...options, send: blocked });
            const date = '2026-11-20', otherDate = '2026-11-19';
            try {
                const draft = await realm.openSupplementDraft();
                draft.startForm(supplement.id);
                draft.writeForm('target', '6');
                draft.writeIntake(date, supplement.id, '4');
                draft.writeIntake(otherDate, supplement.id, '');
                expect(await realm.saveSupplementIntakeDraft(draft, { kind: 'supplement-intake', date, supplementId: supplement.id }))
                    .toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
            } finally { realm.close(); }
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((value: string) => value.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const restored = await openKindeOnlineFitnessRealm(next);
            try {
                const draft = await restored.openSupplementDraft();
                expect(draft.initial.form?.values.target).toBe('6');
                expect(draft.initial.intakes).toMatchObject([{ date: otherDate, amount: '' }]);
                expect(restored.snapshot()?.data.nutrition?.[date]?.supplementsIntake)
                    .toMatchObject([{ supplementId: supplement.id, amount: 4 }]);
                expect(restored.snapshot()?.data.nutrition?.[otherDate]).toBeUndefined();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { restored.close(); }
        } finally { f.close(); }
    });

    it('isolates retained editor evidence across A → B → A and never revives the old realm', async () => {
        const other = 'k_' + 'B'.repeat(43);
        const otherOwner = 'user:' + other;
        const f = await createCloudKeyHttpFixture([uid, other]);
        try {
            await switchedAccount(f);
            await switchedAccount(f, other);
            let active = uid;
            const browserCookies = () => '__Host-logbook_csrf=' + f.sessions.get(active).csrf;
            let dropped = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (path === '/v1/sync/online/commit' && response.status === 200) {
                    dropped = true; throw Error('lost response A');
                }
                if (dropped && path === '/v1/sync/online/receipt') throw Error('connection interrupted A');
                return response;
            });
            const aSlot = protectedDeviceKey('draft_routine', owner);
            const bSlot = protectedDeviceKey('draft_routine', otherOwner);
            const a = await openKindeOnlineFitnessRealm({ ...lossy, expected: principal, browserCookies, stillCurrent: () => active === uid });
            try {
                const draft = await a.openRoutineDraft();
                draft.write({ name: 'Scheda A', exercises: [] });
                expect(await a.saveRoutineDraft(draft)).toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
                const aBytes = localStorage.getItem(aSlot);
                active = other;
                expect(a.isCurrent()).toBe(false);
                await expect(a.openRoutineDraft()).rejects.toThrow();
                const bOptions = { ...firstPartySession(f, (_path, _init, response) => response, other),
                    expected: { ...principal, uid: other }, browserCookies, stillCurrent: () => active === other };
                const b = await openKindeOnlineFitnessRealm(bOptions);
                let bBytes: string | null;
                try {
                    const bDraft = await b.openRoutineDraft();
                    expect(bDraft.initial).toMatchObject({ name: '', submitted: false });
                    bDraft.write({ name: 'Scheda B', exercises: [] });
                    expect(await b.saveRoutineDraft(bDraft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                    expect(b.snapshot()?.data.routines).toMatchObject([{ name: 'Scheda B' }]);
                    const unsent = await b.openRoutineDraft();
                    unsent.write({ name: 'Bozza B non inviata', exercises: [] });
                    bBytes = localStorage.getItem(bSlot);
                    expect(bBytes).toMatch(/^tlb-sealed:v1:/);
                    expect(localStorage.getItem(aSlot)).toBe(aBytes);
                } finally { b.close(); }

                const issued = await issueVerifiedSession(f.db, uid);
                const cookies = issued.setCookies.map((value: string) => value.split(';')[0]).join('; ');
                const csrf = issued.setCookies[1].split(';')[0].split('=')[1];
                f.sessions.set(uid, { cookies, csrf });
                active = uid;
                expect(a.isCurrent()).toBe(false);
                await expect(a.openRoutineDraft()).rejects.toThrow();
                const next = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response),
                    expected: principal, browserCookies, stillCurrent: () => active === uid });
                try {
                    expect(next.snapshot()?.data.routines).toMatchObject([{ name: 'Scheda A' }]);
                    const recovered = await next.openRoutineDraft(next.snapshot()!.data.routines![0].id);
                    expect(recovered.initial).toMatchObject({ name: 'Scheda A', submitted: false });
                    expect(localStorage.getItem(aSlot)).toBeNull();
                    expect(localStorage.getItem(bSlot)).toBe(bBytes!);
                    expect(f.count('online_sync_receipts', uid)).toBe(1);
                    expect(f.count('online_sync_receipts', other)).toBe(1);
                } finally { next.close(); }
            } finally { a.close(); }
        } finally { f.close(); }
    });

    it('reconciles an exact no-op after cleanup failure and refreshes a stale same-session view automatically', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const realm = await openKindeOnlineFitnessRealm(options);
            const slot = protectedDeviceKey('draft_routine', owner);
            try {
                const first = await realm.openRoutineDraft();
                first.write({ name: 'Scheda confermata', exercises: [] });
                expect(await realm.saveRoutineDraft(first)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                const id = realm.snapshot()!.data.routines![0].id;
                const same = await realm.openRoutineDraft(id);
                const removeItem = localStorage.removeItem.bind(localStorage);
                const failure = vi.spyOn(localStorage, 'removeItem').mockImplementation(key => {
                    if (key === slot) throw new Error('device cleanup failed');
                    removeItem(key);
                });
                try {
                    expect(await realm.saveRoutineDraft(same)).toMatchObject({ outcome: { kind: 'local-only' }, draftCleared: false });
                } finally { failure.mockRestore(); }
                const retained = localStorage.getItem(slot);
                expect(retained).toMatch(/^tlb-sealed:v1:/);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                    operation: { type: 'profile.patch', patch: { height: '183' } } })).toEqual({ kind: 'acknowledged' });
                // The realm still displays its older view. Opening the exact
                // draft may refresh it, but must not submit or rewrite it.
                expect(realm.snapshot()?.data.profile?.height).not.toBe('183');
                const recovered = await realm.openRoutineDraft(id);
                expect(recovered.initial).toMatchObject({ name: 'Scheda confermata', submitted: false, editing: true });
                expect(realm.snapshot()?.data.profile?.height).toBe('183');
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it('distinguishes aborted, durable, superseded and lost-vault markers without relying on matching business values', () => {
        const ledger = newOnlineDraftLedger();
        const name = 'draft_routine';
        const id = newOnlineAttemptId();
        const requestHash = 'a'.repeat(64);
        const first = prepareOnlineDraftAttempt(ledger, id, requestHash);
        let marker!: Parameters<typeof classifyOnlineDraftAttempt>[2];
        first.register(name, value => { marker = value; });
        const staged = first.result()!;
        expect(classifyOnlineDraftAttempt(ledger, name, marker)).toBe('aborted');
        expect(classifyOnlineDraftAttempt(staged, name, marker)).toBe('staged');
        const confirmed = settleOnlineDraftAttempt(staged, { batch: { batchId: id }, requestHash }, 'confirmed');
        expect(classifyOnlineDraftAttempt(confirmed, name, marker)).toBe('confirmed');
        expect(classifyOnlineDraftAttempt(settleOnlineDraftAttempt(staged, { batch: { batchId: id }, requestHash }, 'recovery'), name, marker)).toBe('recovery');
        expect(classifyOnlineDraftAttempt(newOnlineDraftLedger(), name, marker)).toBe('unknown');
        expect(classifyOnlineDraftAttempt(undefined, name, marker)).toBe('unknown');
        expect(classifyOnlineDraftAttempt(confirmed, name, { ...marker, requestHash: 'b'.repeat(64) })).toBe('unknown');
        const later = prepareOnlineDraftAttempt(confirmed, newOnlineAttemptId(), null);
        let newer!: typeof marker;
        later.register(name, value => { newer = value; });
        expect(classifyOnlineDraftAttempt(confirmed, name, newer)).toBe('aborted');
        expect(classifyOnlineDraftAttempt(later.result(), name, newer)).toBe('unchanged');
        expect(classifyOnlineDraftAttempt(later.result(), name, marker)).toBe('unknown');
    });

    it('rejects a stale editor after Recovery reopens at the same server revision', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const paths: string[] = [];
            const client = firstPartySession(f, (path, _init, response) => { paths.push(path); return response; });
            const realm = await openKindeOnlineFitnessRealm({ ...client, expected: principal });
            try {
                const before = await get('logbook:v2:' + owner);
                // The independent registry advances, but app D1 and its
                // revision stay identical. A fresh reader must still work.
                f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
                f.registry.exec("UPDATE recovery_control SET mode='open',generation=4 WHERE singleton=1");
                paths.length = 0;
                await expect(realm.submit({ type: 'profile.patch', patch: { height: '181' } })).rejects.toThrow();
                expect(paths).toContain('/v1/consent/status');
                expect(paths).not.toContain('/v1/sync/online/page');
                expect(paths).not.toContain('/v1/sync/online/commit');
                expect(await get('logbook:v2:' + owner)).toBe(before);
                expect(f.count('online_sync_receipts', uid)).toBe(0);
                await realm.refresh();
                expect(await realm.submit({ type: 'profile.patch', patch: { height: '182' } }))
                    .toMatchObject({ kind: 'cloud-acknowledged' });
                expect(realm.snapshot()?.data.profile?.height).toBe('182');
            } finally { realm.close(); }
        } finally { f.close(); }
    });
});

describe('an interrupted save after a new login', () => {
    beforeEach(serializeAccountLocks);

    const date = '2026-12-10';
    async function login(f: Fixture) {
        const issued = await issueVerifiedSession(f.db, uid);
        f.sessions.set(uid, { cookies: issued.setCookies.map((value: string) => value.split(';')[0]).join('; '),
            csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
        return { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
    }
    /** This browser's storage is put aside while another device uses the account. */
    async function onAnotherDevice<T>(run: () => Promise<T>) {
        const database = await entries();
        const values = Object.entries(localStorage) as [string, string][];
        const swap = async (next: typeof database, local: typeof values) => {
            lockAllVaults();
            await clear();
            localStorage.clear();
            await setMany(next);
            for (const [name, value] of local) localStorage.setItem(name, value);
        };
        await swap([], []);
        try { return await run(); } finally { await swap(database, values); }
    }
    async function interrupted(f: Fixture) {
        await switchedAccount(f);
        const first = firstPartySession(f, (_path, _init, response) => response);
        const options = { ...first, expected: principal };
        expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
            operation: [
                { type: 'profile.patch', patch: { height: '170' } },
                { type: 'nutrition-day.patch', date, patch: { weight: 80 } },
                { type: 'activity-steps.set', date, steps: 1000, capturedAt: 100 },
            ],
        })).toEqual({ kind: 'acknowledged' });
        const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
            ? Promise.reject(Error('not delivered')) : first.send(input, init);
        expect(await submitKindeOnlineDomainIntent({ ...options, send: blocked, expectedBase: await editBase(f, 2),
            operation: [
                { type: 'profile.patch', patch: { height: '180' } },
                { type: 'nutrition-day.patch', date, patch: { weight: 81 } },
                { type: 'activity-steps.set', date, steps: 2000, capturedAt: 200 },
            ],
        })).toEqual({ kind: 'pending' });
    }

    it('joins different data from two devices and keeps the last written value of the same one', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await interrupted(f);
            await onAnotherDevice(async () => {
                expect(await submitKindeOnlineDomainIntent({ ...await login(f), expectedBase: await editBase(f, 2),
                    operation: [
                        { type: 'activity-steps.set', date, steps: 3000, capturedAt: 300 },
                        { type: 'nutrition-day.patch', date, patch: { isDayOn: true } },
                    ],
                })).toEqual({ kind: 'acknowledged' });
            });
            const options = await login(f);
            const merged = { profile: { height: '180' }, nutrition: { [date]: { weight: 81, steps: 3000, isDayOn: true } } };
            const state = await withKindeOnlineFitnessReadiness(options, async ({ snapshot }) => snapshot);
            expect(state).toMatchObject({ kind: 'ready', value: { revision: 4, data: merged } });
            expect(f.count('online_sync_receipts', uid)).toBe(3);
            const grant = await unlockVaultForOwner(owner);
            try {
                const backup = JSON.parse((await prepareKindeOnlinePortableBackupJson(options)).json);
                expect(backup.userData).toMatchObject(merged);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('keeps a save the connection stopped before sending and joins it at the next login', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            let connected = true;
            const client = firstPartySession(f, (_path, _init, response) => response);
            const send: typeof fetch = (input, init) => connected
                ? client.send(input, init) : Promise.reject(Error('no network'));
            const phone = await openKindeOnlineFitnessRealm({ ...client, send, expected: principal });
            const draft = await phone.openMeasurementDraft(date);
            draft.write({ ...draft.initial.values, weight: '80', waist: '88' });
            connected = false;
            expect(await phone.saveMeasurementDraft(draft)).toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
            phone.close();
            expect(isVaultUnlocked(owner)).toBe(false);
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            await onAnotherDevice(async () => {
                expect(await submitKindeOnlineDomainIntent({ ...await login(f), expectedBase: await editBase(f, 1), operation: [
                    { type: 'nutrition-day.patch', date, patch: { weight: 79 } },
                    { type: 'activity-steps.set', date, steps: 3000, capturedAt: 300 },
                ] })).toEqual({ kind: 'acknowledged' });
            });

            const reopened = await openKindeOnlineFitnessRealm(await login(f));
            try {
                // The weight written later elsewhere wins; the waist was written only here.
                expect(reopened.snapshot()?.data.nutrition?.[date]).toMatchObject({ weight: 79, waist: 88, steps: 3000 });
                expect((await reopened.openMeasurementDraft(date)).initial.values).toMatchObject({ weight: '79', waist: '88' });
                expect(localStorage.getItem(protectedDeviceKey('draft_measurement', owner))).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { reopened.close(); }
        } finally { f.close(); }
    });

    it('does not keep a save the server refused for another reason', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            let refuse = false;
            const client = firstPartySession(f, (_path, _init, response) => response);
            const send: typeof fetch = (input, init) => refuse
                ? Promise.resolve(new Response('{}', { status: 403 })) : client.send(input, init);
            const realm = await openKindeOnlineFitnessRealm({ ...client, send, expected: principal });
            const before = await get('logbook:v2:' + owner);
            refuse = true;
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '180' } })).rejects.toThrow();
            expect(await get('logbook:v2:' + owner)).toBe(before);
            realm.close();
        } finally { f.close(); }
    });

    it('keeps the diary usable when the interrupted save no longer fits beside newer data', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const recorded = (id: string) => ({ type: 'history.upsert' as const, workout: {
                id, date, routineName: id, exercises: [{ id: 'e-' + id, exId: 'bench', sets: [], sessionNote: 'x'.repeat(450_000) }],
            } });
            await switchedAccount(f);
            const first = firstPartySession(f, (_path, _init, response) => response);
            const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
                ? Promise.reject(Error('not delivered')) : first.send(input, init);
            expect(await submitKindeOnlineDomainIntent({ ...first, send: blocked, expected: principal,
                expectedBase: await editBase(f, 1), operation: recorded('phone') })).toEqual({ kind: 'pending' });
            await onAnotherDevice(async () => {
                expect(await submitKindeOnlineDomainIntent({ ...await login(f), expectedBase: await editBase(f, 1),
                    operation: recorded('tablet') })).toEqual({ kind: 'acknowledged' });
            });
            const ids = async () => {
                const state = await withKindeOnlineFitnessReadiness(await login(f), async ({ snapshot }) => snapshot);
                if (state.kind !== 'ready') return state;
                return state.value.data.history?.map(workout => workout.id);
            };
            expect(await ids()).toEqual(['tablet']);
            expect(await ids()).toEqual(['tablet']);
            expect(f.count('online_sync_receipts', uid)).toBe(1);
        } finally { warned.mockRestore(); f.close(); }
    });

    it('never reopens a workout deleted by the interrupted save', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            const workout = { id: 'w1', date, routineName: 'Push', exercises: [] };
            const start = { type: 'active-workout.set' as const, workout };
            await switchedAccount(f);
            expect(await submitKindeOnlineDomainIntent({ ...await login(f), expectedBase: await editBase(f, 1), operation: start }))
                .toEqual({ kind: 'acknowledged' });
            const first = firstPartySession(f, (_path, _init, response) => response);
            const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
                ? Promise.reject(Error('not delivered')) : first.send(input, init);
            expect(await submitKindeOnlineDomainIntent({ ...first, send: blocked, expected: principal, expectedBase: await editBase(f, 2),
                operation: { type: 'active-workout.set', workout: null, deletedWorkoutId: 'w1' } })).toEqual({ kind: 'pending' });
            await onAnotherDevice(async () => {
                expect(await submitKindeOnlineDomainIntent({ ...await login(f), expectedBase: await editBase(f, 2),
                    operation: { type: 'profile.patch', patch: { height: '190' } } })).toEqual({ kind: 'acknowledged' });
            });
            const state = await withKindeOnlineFitnessReadiness(await login(f), async ({ snapshot }) => snapshot);
            expect(state).toMatchObject({ kind: 'ready', value: { data: { activeWorkout: null, profile: { height: '190' } } } });
            if (state.kind !== 'ready') return;
            await expect(submitKindeOnlineDomainIntent({ ...await login(f), expectedBase: await editBase(f, state.value.revision), operation: start }))
                .rejects.toThrow();
        } finally { f.close(); }
    });

    it('delivers the interrupted save once and accepts a later change', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await interrupted(f);
            const first = await withKindeOnlineFitnessReadiness(await login(f), async ({ snapshot }) => snapshot);
            expect(first).toMatchObject({ kind: 'ready', value: { revision: 3, data: { profile: { height: '180' } } } });
            const options = await login(f);
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 3),
                operation: { type: 'profile.patch', patch: { height: '190' } } })).toEqual({ kind: 'acknowledged' });
            const after = await withKindeOnlineFitnessReadiness(await login(f), async ({ snapshot }) => snapshot);
            expect(after).toMatchObject({ kind: 'ready', value: { revision: 4, data: { profile: { height: '190' },
                nutrition: { [date]: { weight: 81, steps: 2000 } } } } });
            expect(f.count('online_sync_receipts', uid)).toBe(3);
        } finally { f.close(); }
    });
});
