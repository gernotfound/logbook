import 'fake-indexeddb/auto';
import { clear } from 'idb-keyval';
import { afterEach, beforeEach, vi } from 'vitest';
import { LEGAL_VERSIONS } from '../legalVersions';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { initializeLocal, readLocal } from '../sync/localArchiveBootstrap';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { lockAllVaults } from '../sync/secureArchiveSession';
import { activateGuestSession, GUEST_SESSION_KEY } from '../sync/session';
import { userOwner } from '../sync/owner';
import { guestKindeAccountEscrowStorageKey } from '../sync/guestKindeAccountEscrowRecord';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { useAppStore } from '../../store/useAppStore';
import { inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import { reserveKindeGuestTransferIntent } from './kindeCandidateGuestTransferIntent';
import { stageKindeGuestTransferHandoff } from './kindeCandidateGuestTransferHandoff';

export const UID = 'k_' + 'A'.repeat(43);
export const OWNER = userOwner(UID);
export const ESCROW_KEY = guestKindeAccountEscrowStorageKey(OWNER);
export const CSRF = 'A'.repeat(43);
export const cookie = () => '__Host-logbook_csrf=' + CSRF;
export const guestKey = 'logbook:v2:guest';
export const generation = 'c'.repeat(32);
export const seed = (): UserData => UserDataSchema.parse({
    profile: { height: '183' },
    history: [{ id: 'guest-workout', date: '2026-12-01',
        routineName: 'Ospite', exercises: [] }],
    nutrition: { '2026-12-01': { date: '2026-12-01', meals: [] } },
}) as UserData;
export const principal = { uid: UID, fenceEpoch: 1, healthConsentRevision: 1 };
export const signedConsent = {
    uid: UID, status: 'active', revision: 1, fenceEpoch: 1,
    privacyVersion: LEGAL_VERSIONS.privacy,
    termsVersion: LEGAL_VERSIONS.terms,
    acceptedAt: '2026-11-15T10:00:00.000Z',
    observedAtMs: Date.parse('2026-11-15T10:00:00.000Z'),
};
export const reply = (value: unknown) => new Response(JSON.stringify(value), {
    status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const accessResponses = () => [
    reply({ authenticated: true, uid: UID, emailVerified: true, fenceEpoch: 1,
        healthConsentRevision: 1 }),
    reply(signedConsent),
    reply({ authenticated: true, uid: UID, emailVerified: true, fenceEpoch: 1,
        healthConsentRevision: 1 }),
];
export function mockedAccess(includeWitness: boolean, repeat = 1) {
    const routes: string[] = [];
    const responses: Response[] = [];
    for (let i = 0; i < repeat; i++) {
        routes.push('/api/auth/session', '/v1/consent/status', '/api/auth/session');
        responses.push(...accessResponses());
        if (includeWitness && i === 0) {
            routes.push('/api/auth/kinde/transfer/status');
            responses.push(reply({ status: 'matched', uid: UID, fenceEpoch: 1 }));
        }
    }
    const send = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        if (url !== routes.shift() || !init || init.method !== 'POST'
            || init.credentials !== 'same-origin' || init.cache !== 'no-store'
            || init.redirect !== 'error' || init.body !== undefined) {
            throw new Error('Unexpected non-read-only Kinde request');
        }
        const result = responses.shift();
        if (!result) throw new Error('Missing fixture response');
        return result;
    });
    return send;
}

/** Exact read-only route order: first preflight (access, witness, access),
 * then mode-pivot preflight repeated under the guest lifecycle lock. */
export function mockedGuestModeHandoffAccess() {
    const routes = [
        '/api/auth/session', '/v1/consent/status', '/api/auth/session',
        '/api/auth/kinde/transfer/status',
        '/api/auth/session', '/v1/consent/status', '/api/auth/session',
        '/api/auth/session', '/v1/consent/status', '/api/auth/session',
        '/api/auth/kinde/transfer/status',
        '/api/auth/session', '/v1/consent/status', '/api/auth/session',
    ];
    const responses = [
        ...accessResponses(), reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
        ...accessResponses(), ...accessResponses(),
        reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
        ...accessResponses(),
    ];
    return vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
        if (route !== routes.shift() || !init || init.method !== 'POST'
            || init.credentials !== 'same-origin' || init.cache !== 'no-store'
            || init.redirect !== 'error' || init.body !== undefined) {
            throw new Error('Unexpected non-read-only Kinde request');
        }
        const response = responses.shift();
        if (!response) throw new Error('Missing fixture response');
        return response;
    });
}


export function registerKindeGuestEscrowFixture() {
    beforeEach(async () => {
        lockAllVaults();
        localStorage.clear();
        sessionStorage.clear();
        await clear();
        vi.stubGlobal('navigator', {
            onLine: true,
            locks: { request: async (_name: string, _opts: unknown,
                run: () => Promise<unknown>) => run() },
        });
        localStorage.setItem('logbook_is_guest', 'true');
        localStorage.setItem(GUEST_SESSION_KEY, generation);
        activateGuestSession(generation);
        await createAndMigrateVault('guest');
        await initializeLocal('guest', seed());
        useAppStore.setState({
            userData: seed(), dataOwner: 'guest', localWorkout: null,
            localPersistenceBlocked: false, syncing: false,
            flushPendingSyncs: async () => {},
        });
    });
    afterEach(() => {
        lockAllVaults();
        useAppStore.getState().resetStore();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });
}


export async function stageGuestMarker() {
    const source = await inspectKindeGuestTransferSource();
    const intent = await reserveKindeGuestTransferIntent(source, 'register');
    await stageKindeGuestTransferHandoff({
        source, intent, send: mockedAccess(true),
        browserCookies: cookie, stillCurrent: () => true,
    });
    return intent;
}
export async function emptyGuestBusinessFixture() {
    const empty = UserDataSchema.parse({}) as UserData;
    const before = (await readLocal('guest'))!;
    await updateArchiveRecord<LocalEnvelope>('guest', original => {
        if (!original || original.revision !== before.revision) {
            throw new Error('Guest fixture changed');
        }
        return { ...original, data: empty, baseline: empty,
            revision: original.revision + 1 };
    });
    useAppStore.setState({ userData: empty, dataOwner: 'guest' });
}
export const escrowRequest = () => ({
    stillCurrent: () => true, browserCookies: cookie,
    send: mockedAccess(true, 2),
});
