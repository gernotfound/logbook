import 'fake-indexeddb/auto';
import { del, get, set } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { readLocal } from '../sync/localArchiveBootstrap';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { prepareKindeGuestAccountEscrowCandidate } from './kindeCandidateGuestTransferEscrowPreparation';
import { inspectKindeGuestOwnerSwitchPreflight } from './kindeCandidateGuestOwnerSwitchPreflight';
import { selectKindeGuestAccountModeCandidate } from './kindeCandidateGuestOwnerModeHandoff';
import { reopenOriginalKindeGuestViewCandidate } from './kindeCandidateGuestModeRecovery';
import { assertNoOrphanedGuestKindeHandoff } from './guestKindeLifecycleSafety';
import * as guestSource from '../sync/guestKindeSourceCiphertext';
import * as browserStorage from '../sync/browserStorage';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { lockAllVaults, requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import { LocalCiphertextError, sealLocalJson } from '../sync/secureArchiveCipher';
import { captureSession, GUEST_SESSION_KEY, invalidateSession, isActiveGuestSession } from '../sync/session';
import { markTabSnapshotClean } from '../sync/tabSnapshotCausality';
import * as tabSnapshot from '../sync/tabSnapshotCausality';
import { stageGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { updateArchiveRecord, GuestKindeTransferFrozenError } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { useAppStore } from '../../store/useAppStore';
import { inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import { reserveKindeGuestTransferIntent } from './kindeCandidateGuestTransferIntent';
import * as guestHandoff from './kindeCandidateGuestTransferHandoff';
import { inspectKindeGuestAccountEscrow, stageKindeGuestAccountEscrow } from './kindeCandidateGuestTransferAccountEscrow';
import { registerKindeGuestEscrowFixture, UID, OWNER, ESCROW_KEY, cookie, guestKey, generation, principal, mockedAccess, mockedGuestModeHandoffAccess, stageGuestMarker, escrowRequest } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

describe('guest→Kinde escrow: local preparation, cutover and recovery (candidate only)', () => {
    it('rejects a login reservation before staging an owner escrow', async () => {
        await stageGuestMarker();
        const guestBefore = await get(guestKey);
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        const raw = JSON.parse(localStorage.getItem(key)!);
        localStorage.setItem(key, JSON.stringify({ ...raw, mode: 'login' }));
        const send = mockedAccess(true, 2);
        await expect(stageKindeGuestAccountEscrow({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBefore);
        expect(await get(ESCROW_KEY)).toBeUndefined();
    });

    it('saves guest business under the independent Kinde DEK without owner cutover', async () => {
        const intent = await stageGuestMarker();
        const guestCipher = await get(guestKey);
        const accountEscrow = await stageKindeGuestAccountEscrow(escrowRequest());
        const raw = await get(ESCROW_KEY);
        expect(accountEscrow).toMatchObject({
            format: 2, owner: OWNER, uid: UID,
            handoff: { intentId: intent.id, targetUid: UID, consentRevision: 1 },
            data: { profile: { height: '183' }, history: [{ id: 'guest-workout' }] },
        });
        expect(accountEscrow.data.legalConsent).toBeUndefined();
        expect(accountEscrow.guestCiphertextDigest).toMatch(/^[a-f0-9]{64}$/);
        expect(raw).toMatch(/^tlb-sealed:v1:/);
        expect(String(raw)).not.toContain('guest-workout');
        expect(String(raw)).not.toContain(UID);
        expect(await get(guestKey)).toBe(guestCipher);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('reopens the same sealed business after guest mode is retired, without opening guest vault', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const saved = await get(ESCROW_KEY);
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        await expect(readLocal('guest')).rejects.toThrow();
        const observation = await inspectKindeGuestAccountEscrow({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(observation).toMatchObject({
            kind: 'sealed-account-escrow', owner: OWNER, uid: UID,
            business: { profile: { height: '183' },
                history: [{ id: 'guest-workout' }] },
        });
        expect(await get(ESCROW_KEY)).toBe(saved);
        expect(await get(guestKey)).toMatch(/^tlb-sealed:v1:/);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
    });


    it.each([
        ['missing', false],
        ['malformed', true],
    ] as const)('rejects a %s original guest archive after owner switch without misreporting a valid edit', async (_label, malformed) => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const escrowBytes = await get(ESCROW_KEY);
        const originalGuest = await get(guestKey);
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        if (malformed) await set(guestKey, 'tlb-sealed:v1:invalid');
        else await del(guestKey);
        const expectedBytes = await get(guestKey);
        const observation = inspectKindeGuestAccountEscrow({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        if (malformed) await expect(observation).rejects.toBeInstanceOf(LocalCiphertextError);
        else await expect(observation).resolves.toMatchObject({
            kind: 'sealed-account-escrow', source: 'absent',
        });
        expect(await get(guestKey)).toBe(expectedBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(expectedBytes).not.toBe(originalGuest);
    });

    it('does not present withdrawn guest consent as a recoverable late edit in account mode', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        await expect(inspectKindeGuestAccountEscrow({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow(/non verificabile/);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('only observes an authenticated late guest edit after owner switch, never replaces escrow', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const before = (await readLocal('guest'))!;
        const edited = { ...before.data, profile: { ...before.data.profile, height: '184' } };
        const changed = sealLocalJson(requireUnlockedLocalKey('guest'), 'guest', guestKey, {
            ...before, data: edited, baseline: edited, revision: before.revision + 1,
        });
        const escrowBytes = await get(ESCROW_KEY);
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        await set(guestKey, changed);
        const observed = await inspectKindeGuestAccountEscrow({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(observed).toMatchObject({
            kind: 'sealed-account-escrow', source: 'changed-requires-new-choice',
        });
        expect(await get(guestKey)).toBe(changed);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
    });

    it('prepares an escrow through the actual guest marker/owner vault boundaries without cloud writes', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const handoffSend = mockedAccess(true);
        const accountSend = mockedAccess(true, 2);
        let calls = 0;
        const send = vi.fn<typeof fetch>().mockImplementation((url, init) => {
            calls++;
            return calls <= 4 ? handoffSend(url, init) : accountSend(url, init);
        });
        expect(await prepareKindeGuestAccountEscrowCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).toBe('account-escrow-preserved');
        expect(calls).toBe(11);
        const marker = (await readLocal('guest'))?.guestKindeHandoff;
        expect(marker).toMatchObject({
            intentId: intent.id, guestGeneration: source.witness.guestGeneration,
            targetUid: UID, consentRevision: 1,
        });
        const firstEscrow = await get(ESCROW_KEY);
        expect(firstEscrow).toMatch(/^tlb-sealed:v1:/);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(await prepareKindeGuestAccountEscrowCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedAccess(true, 2),
        })).toBe('account-escrow-preserved');
        expect(await get(ESCROW_KEY)).toBe(firstEscrow);
        expect((await readLocal('guest'))?.guestKindeHandoff).toEqual(marker);
    });

    it('checks guest and account ciphertext plus current Kinde consent before any owner switch', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const result = await inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedAccess(true, 4),
        });
        expect(result).toMatchObject({
            kind: 'guest-and-account-copies-intact',
            intentId: intent.id, targetUid: UID, sourceDigest: expect.any(String),
        });
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('blocks pre-switch verification when RAM diverged after the tab clean snapshot', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        useAppStore.setState({
            userData: { ...useAppStore.getState().userData!,
                profile: { ...useAppStore.getState().userData!.profile, height: '199' } },
        });
        const send = mockedAccess(true, 4);
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('refuses a validly encrypted but business-divergent account escrow before cutover', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const grant = await createAndMigrateVault(OWNER);
        let rewritten!: string;
        try {
            const escrow = (await readGuestKindeAccountEscrow(OWNER))!;
            rewritten = sealLocalJson(requireUnlockedLocalKey(OWNER), OWNER, ESCROW_KEY, {
                ...escrow, data: { ...escrow.data,
                    profile: { ...escrow.data.profile, height: '199' } },
            });
            await set(ESCROW_KEY, rewritten);
        } finally { grant.release(); }
        const send = mockedAccess(true, 4);
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(rewritten);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('discards a successful Kinde observation when RAM changed during its requests', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const trusted = mockedAccess(true, 4);
        let requests = 0;
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            requests++;
            const response = await trusted(route, init);
            if (requests === 5) {
                useAppStore.setState({
                    userData: { ...useAppStore.getState().userData!,
                        profile: { ...useAppStore.getState().userData!.profile, height: '187' } },
                });
            }
            return response;
        });
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(requests).toBeGreaterThanOrEqual(5);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('switches only browser mode after authenticated escrow verification and keeps guest bytes for recovery', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        const send = mockedGuestModeHandoffAccess();

        const result = await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        });

        expect(result).toEqual({
            kind: 'account-mode-selected-guest-preserved', reloadRequired: true, uid: UID, intentId: intent.id,
        });
        expect(send).toHaveBeenCalledTimes(14);
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).not.toBeNull();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(useAppStore.getState().userData).toBeNull();

        // Simulate process loss: after restart, guest DEK is not required
        // to authenticate and reopen the destination escrow using Kinde.
        lockAllVaults();
        invalidateSession();
        const recovered = await inspectKindeGuestAccountEscrow({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(recovered).toMatchObject({
            kind: 'sealed-account-escrow', source: 'intact',
            intentId: intent.id, uid: UID, business: { profile: { height: '183' } },
        });
        expect(await get(guestKey)).toBe(guestBytes);
    });

    it('reopens the exact original guest in read-only transfer state without Kinde after a mode switch', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        lockAllVaults();
        invalidateSession();
        const offline = vi.fn(() => { throw new Error('Kinde unreachable'); });
        vi.stubGlobal('fetch', offline);

        expect(await reopenOriginalKindeGuestViewCandidate()).toEqual({
            kind: 'original-guest-mode-restored-reload-required',
            generation, intentId: intent.id,
        });
        expect(offline).not.toHaveBeenCalled();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
        expect(isActiveGuestSession()).toBe(true);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        const grant = await createAndMigrateVault('guest');
        try {
            expect((await readLocal('guest'))?.guestKindeHandoff?.intentId).toBe(intent.id);
            await expect(updateArchiveRecord<LocalEnvelope>('guest', current =>
                current ? { ...current, data: { ...current.data,
                    profile: { ...current.data.profile, height: '188' } } } : current,
            )).rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
        } finally { grant.release(); }
    });

    it('preserves RAM and the account mode when data appears during offline guest authentication', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        lockAllVaults();
        invalidateSession();
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        const data = UserDataSchema.parse({ profile: { height: '196' } }) as UserData;
        const digest = guestHandoff.computeKindeGuestHandoffSourceDigest;
        const proof = vi.spyOn(guestHandoff, 'computeKindeGuestHandoffSourceDigest')
            .mockImplementation(async (...args) => {
                const result = await digest(...args);
                useAppStore.setState({ userData: data, dataOwner: OWNER });
                return result;
            });

        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toThrow();
        expect(proof).toHaveBeenCalled();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        expect(useAppStore.getState().userData).toEqual(data);
        expect(useAppStore.getState().dataOwner).toBe(OWNER);
    });

    it('rolls back the guest mode if session capture fails immediately after the pivot', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        lockAllVaults();
        invalidateSession();
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        const reservation = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent');
        const read = browserStorage.readBrowserValueStrict;
        let injected = false;
        vi.spyOn(browserStorage, 'readBrowserValueStrict').mockImplementation(key => {
            const value = read(key);
            if (key === 'logbook_is_guest' && value === 'true' && !injected) {
                injected = true;
                throw new browserStorage.BrowserStorageError(
                    'read', key, new Error('Synthetic session capture failure'),
                );
            }
            return value;
        });

        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toBeInstanceOf(
            browserStorage.BrowserStorageError,
        );
        expect(injected).toBe(true);
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(reservation);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
        expect(useAppStore.getState().userData).toBeNull();
        expect(isActiveGuestSession()).toBe(false);
    });

    it('does not reopen an editable guest when the source reservation was lost', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        localStorage.removeItem('logbook:v2:guest:kinde-transfer-intent');
        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('refuses offline guest recovery for a foreign or replaced transfer reservation', async () => {
        const originalIntent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        const guestBytes = await get(guestKey);
        const accountBytes = await get(ESCROW_KEY);
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent',
            JSON.stringify({ ...originalIntent, id: 'f'.repeat(32) }));
        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(accountBytes);
    });

    it('preserves account-mode recovery when original guest ciphertext is corrupted', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        await selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedGuestModeHandoffAccess(),
        });
        const escrowBytes = await get(ESCROW_KEY);
        const broken = 'tlb-sealed:v1:invalid-guest';
        await set(guestKey, broken);
        await expect(reopenOriginalKindeGuestViewCandidate()).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('false');
        expect(await get(guestKey)).toBe(broken);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('rejects a guest owner switch over any existing account envelope without deleting either copy', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:occupied');
        const send = mockedGuestModeHandoffAccess();
        await expect(selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await get('logbook:v2:' + OWNER)).toBe('tlb-sealed:v1:occupied');
        expect(useAppStore.getState().userData?.profile?.height).toBe('183');
    });

    it('rejects an old-tab ciphertext write between Kinde checks and the guest-mode pivot', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const original = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const trusted = mockedGuestModeHandoffAccess();
        let requests = 0;
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            requests++;
            const response = await trusted(route, init);
            if (requests === 11) {
                const guest = (await readLocal('guest'))!;
                await set(guestKey, sealLocalJson(requireUnlockedLocalKey('guest'),
                    'guest', guestKey, { ...guest, revision: guest.revision + 1,
                        data: { ...guest.data,
                            profile: { ...guest.data.profile, height: '195' } } }));
            }
            return response;
        });
        await expect(selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(requests).toBeGreaterThanOrEqual(11);
        expect(await get(guestKey)).not.toBe(original);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(useAppStore.getState().userData?.profile?.height).toBe('183');
    });

    it.each(['ram', 'reservation'] as const)('rejects a late %s change during final ciphertext verification without switching or discarding data', async (change) => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const send = mockedGuestModeHandoffAccess();
        const verify = guestSource.assertGuestKindeSourceCiphertextUnchanged;
        let injected = false;
        vi.spyOn(guestSource, 'assertGuestKindeSourceCiphertextUnchanged')
            .mockImplementation(async (...args) => {
                await verify(...args);
                // The final proof runs after all 14 real-contract mocked
                // access/witness calls. Preserve the actual ciphertext check.
                if (send.mock.calls.length !== 14) return;
                injected = true;
                if (change === 'ram') {
                    const state = useAppStore.getState();
                    useAppStore.setState({
                        userData: { ...state.userData!,
                            profile: { ...state.userData!.profile, height: '197' } },
                    });
                } else {
                    localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'tampered-reservation');
                }
            });
        await expect(selectKindeGuestAccountModeCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(injected).toBe(true);
        expect(send).toHaveBeenCalledTimes(14);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(useAppStore.getState().userData?.profile?.height)
            .toBe(change === 'ram' ? '197' : '183');
        if (change === 'reservation') {
            expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe('tampered-reservation');
        }
    });

    it('does not interpret an absent clean-tab witness as authorization to transfer', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        vi.spyOn(tabSnapshot, 'readTabSnapshotState').mockReturnValue(undefined);
        const send = mockedAccess(true, 4);
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('rejects a guest owner switch preflight while a tab has unsaved sync state', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        useAppStore.setState({ syncing: true });
        const send = mockedAccess(true, 4);
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('rejects a changed guest reservation during Kinde attestation without removing copies', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        markTabSnapshotClean(captureSession(), useAppStore.getState().userData!);
        const trusted = mockedAccess(true, 4);
        let requests = 0;
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            requests++;
            const response = await trusted(route, init);
            if (requests === 5) {
                localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'tampered-reservation');
            }
            return response;
        });
        await expect(inspectKindeGuestOwnerSwitchPreflight({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(requests).toBeGreaterThan(0);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('detects an orphaned encrypted guest marker even after its plain reservation is lost', async () => {
        await stageGuestMarker();
        const originalGuest = await get(guestKey);
        localStorage.removeItem('logbook:v2:guest:kinde-transfer-intent');
        await expect(assertNoOrphanedGuestKindeHandoff()).rejects.toThrow('Trasferimento ospite in corso');
        expect(await get(guestKey)).toBe(originalGuest);
        expect((await readLocal('guest'))?.guestKindeHandoff?.sourceDigest).toMatch(/^[a-f0-9]{64}$/);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('does not replace an orphaned guest generation after an interrupted mode switch', async () => {
        await stageGuestMarker();
        const originalGuest = await get(guestKey);
        localStorage.removeItem('logbook:v2:guest:kinde-transfer-intent');
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        await expect(assertNoOrphanedGuestKindeHandoff()).rejects.toThrow('Trasferimento ospite in corso');
        expect(await get(guestKey)).toBe(originalGuest);
        expect(localStorage.getItem(GUEST_SESSION_KEY)).toBe(generation);
    });

    it('keeps the first ciphertext and receipt during an identical retry after a lost response', async () => {
        await stageGuestMarker();
        const first = await stageKindeGuestAccountEscrow(escrowRequest());
        const original = await get(ESCROW_KEY);
        const retried = await stageKindeGuestAccountEscrow(escrowRequest());
        expect(retried).toEqual(first);
        expect(await get(ESCROW_KEY)).toBe(original);
    });

    it('refuses another valid attempt without replacing the first escrow ciphertext', async () => {
        await stageGuestMarker();
        const originalRecord = await stageKindeGuestAccountEscrow(escrowRequest());
        const original = await get(ESCROW_KEY);
        const unlock = await createAndMigrateVault(OWNER);
        try {
            await expect(stageGuestKindeAccountEscrow(OWNER, {
                ...originalRecord,
                handoff: { ...originalRecord.handoff, intentId: 'f'.repeat(32) },
            }, () => true)).rejects.toThrow(/già esistente/);
        } finally { unlock.release(); }
        expect(await get(ESCROW_KEY)).toBe(original);
    });

    it('fails closed on a malformed owner ciphertext and never overwrites it', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const corrupt = 'tlb-sealed:v1:invalid';
        await set(ESCROW_KEY, corrupt);
        await expect(stageKindeGuestAccountEscrow(escrowRequest())).rejects.toThrow();
        expect(await get(ESCROW_KEY)).toBe(corrupt);
    });

});
