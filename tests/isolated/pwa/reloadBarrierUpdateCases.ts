import { it, expect, vi } from 'vitest';
import { startGuestSession } from '../../guestSession';
import type { ReloadSuiteContext } from './reloadBarrier.test';

export function registerReloadUpdateCases(ctx: ReloadSuiteContext): void {
    const { app, clear, get, set, prepareForReload, isReloadSessionCurrent, safeHardReload, requiredUpdateHardReload, invalidateSession, BrowserStorageError, deviceKey, protectedDeviceKey, readDeviceValueStrict, requireUnlockedLocalKey, openLocalJson, sealLocalJson } = ctx;

    it('updates from the login screen without an active guest session or deleting the stored archive', async () => {
        const existing = await get('logbook:v2:guest');
        ctx.disk.delete('logbook_is_guest');
        app.state = { userData: null, localWorkout: null, dataOwner: null };
        const reload = vi.fn();
    
        await safeHardReload(reload);
    
        expect(reload).toHaveBeenCalledTimes(1);
        expect(app.flush).not.toHaveBeenCalled();
        expect(await get('logbook:v2:guest')).toEqual(existing);
        expect(ctx.disk.has('logbook_is_guest')).toBe(false);
    });
    
    
    it('keeps the reload blocked if the login screen still holds unowned business data', async () => {
        ctx.disk.delete('logbook_is_guest');
        const reload = vi.fn();
    
        await expect(safeHardReload(reload)).rejects.toThrow('Sessione cambiata');
        expect(reload).not.toHaveBeenCalled();
    });
    
    it('does not treat a revoked guest marker as a safe login-screen update', async () => {
        ctx.disk.delete('logbook_is_guest');
        app.state = { userData: null, localWorkout: null, dataOwner: null };
        ctx.disk.set('logbook_is_guest', 'true');
        ctx.disk.set('logbook_guest_revoked_v1', 'revoked');
        const reload = vi.fn();
    
        await expect(safeHardReload(reload)).rejects.toThrow('Sessione cambiata');
        expect(reload).not.toHaveBeenCalled();
    });
    
    it('fences a login-screen update if the session changes after preparation', async () => {
        ctx.disk.delete('logbook_is_guest');
        app.state = { userData: null, localWorkout: null, dataOwner: null };
        const prepared = await prepareForReload();
        invalidateSession();
        expect(isReloadSessionCurrent(prepared)).toBe(false);
    });
    
    it('hard reloads only after the durable reload barrier succeeds', async () => {
        app.flush.mockRejectedValue(new Error('offline'));
        const reload = vi.fn(() => {
            expect(ctx.disk.get(protectedDeviceKey('workout', 'guest'))).toMatch(/^tlb-sealed:/);
            expect(readDeviceValueStrict('workout', 'guest')).not.toBeNull();
        });
        await safeHardReload(reload);
        expect(app.flush).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledTimes(1);
    });
    
    it('never hard reloads when the durable reload barrier rejects', async () => {
        await clear();
        app.flush.mockRejectedValue(new Error('offline'));
        const reload = vi.fn();
        await expect(safeHardReload(reload)).rejects.toThrow('non sono ancora salvate');
        expect(reload).not.toHaveBeenCalled();
    });
    
    it('reloads an update-required app without parsing a future local envelope and preserves the active workout snapshot', async () => {
        const archiveKey = 'logbook:v2:guest';
        const sealed = await get<string>(archiveKey);
        expect(sealed).toMatch(/^tlb-sealed:/);
        const key = requireUnlockedLocalKey('guest');
        const raw = openLocalJson(key, 'guest', archiveKey, sealed!) as Record<string, unknown>;
        await set(archiveKey, sealLocalJson(key, 'guest', archiveKey, { ...raw, dataSchemaVersion: 99 }));
    
        await expect(prepareForReload()).rejects.toThrow(/aggiorna TheLogBook/i);
    
        const reload = vi.fn();
        await requiredUpdateHardReload(reload);
    
        expect(reload).toHaveBeenCalledTimes(1);
        expect(JSON.parse(readDeviceValueStrict('workout', 'guest')!)).toEqual(app.state.localWorkout);
        expect(ctx.disk.has(deviceKey('workout', 'guest'))).toBe(false);
        expect(ctx.disk.get(protectedDeviceKey('workout', 'guest'))).toMatch(/^tlb-sealed:/);
    });
    
    it('waits for the replacement service worker to install before a required-update reload', async () => {
        const worker = Object.assign(new EventTarget(), {
            state: 'installing' as ServiceWorkerState,
            postMessage: vi.fn(() => {
                worker.state = 'activated';
                worker.dispatchEvent(new Event('statechange'));
            }),
        });
        const stateListener = vi.spyOn(worker, 'addEventListener');
        const registration = {
            waiting: null as ServiceWorker | null,
            installing: worker as unknown as ServiceWorker,
            update: vi.fn(async () => undefined),
        };
        vi.stubGlobal('navigator', {
            serviceWorker: Object.assign(new EventTarget(), {
                getRegistration: vi.fn(async () => registration),
                controller: null,
            }),
        });
    
        const reload = vi.fn();
        const attempt = requiredUpdateHardReload(reload);
        await vi.waitFor(() => expect(stateListener).toHaveBeenCalledWith('statechange', expect.any(Function)));
        expect(reload).not.toHaveBeenCalled();
    
        registration.waiting = worker as unknown as ServiceWorker;
        worker.state = 'installed';
        worker.dispatchEvent(new Event('statechange'));
        await attempt;
    
        expect(registration.update).not.toHaveBeenCalled(); // already installing
        expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
        expect(reload).toHaveBeenCalledTimes(1);
    });
    
    it('blocks an offline required-update reload when there is no replacement worker, preserving the encrypted workout', async () => {
        vi.stubGlobal('navigator', {
            onLine: false,
            serviceWorker: { getRegistration: vi.fn(async () => undefined) },
        });
        const before = await get('logbook:v2:guest');
        const reload = vi.fn();

        await expect(requiredUpdateHardReload(reload)).rejects.toThrow('serve la connessione');

        expect(reload).not.toHaveBeenCalled();
        expect(await get('logbook:v2:guest')).toEqual(before);
        expect(readDeviceValueStrict('workout', 'guest')).not.toBeNull();
    });

    it('allows an offline required-update reload after the installed replacement activates', async () => {
        const worker = Object.assign(new EventTarget(), {
            state: 'installed' as ServiceWorkerState,
            postMessage: vi.fn(() => {
                worker.state = 'activated';
                worker.dispatchEvent(new Event('statechange'));
            }),
        });
        vi.stubGlobal('navigator', {
            onLine: false,
            serviceWorker: Object.assign(new EventTarget(), {
                getRegistration: vi.fn(async () => ({ waiting: worker })),
                controller: null,
            }),
        });
        const reload = vi.fn();

        await requiredUpdateHardReload(reload);

        expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
        expect(reload).toHaveBeenCalledOnce();
    });

    it('waits for complete activation even if the targeted offline worker already controls the page', async () => {
        const worker = Object.assign(new EventTarget(), {
            state: 'installed' as ServiceWorkerState,
            postMessage: vi.fn(),
        });
        const onControllerChange = vi.fn();
        const container = Object.assign(new EventTarget(), {
            getRegistration: vi.fn(async () => ({ waiting: worker })),
            controller: null as typeof worker | null,
        });
        const removeWorkerListener = vi.spyOn(worker, 'removeEventListener');
        const removeControllerListener = vi.spyOn(container, 'removeEventListener');
        container.addEventListener('controllerchange', onControllerChange);
        vi.stubGlobal('navigator', { onLine: false, serviceWorker: container });
        const reload = vi.fn();

        const pending = requiredUpdateHardReload(reload);
        await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' }));
        expect(reload).not.toHaveBeenCalled();

        worker.state = 'activating';
        container.controller = worker;
        container.dispatchEvent(new Event('controllerchange'));
        await Promise.resolve();
        expect(reload).not.toHaveBeenCalled();

        // Control alone does not prove that the activate event finished.
        worker.state = 'activated';
        worker.dispatchEvent(new Event('statechange'));
        await pending;

        expect(reload).toHaveBeenCalledOnce();
        expect(removeWorkerListener).toHaveBeenCalledWith('statechange', expect.any(Function));
        expect(removeControllerListener).toHaveBeenCalledWith('controllerchange', expect.any(Function));
        expect(onControllerChange).toHaveBeenCalledOnce();
    });

    it('does not trust an offline waiting worker until it actually activates', async () => {
        const waiting = Object.assign(new EventTarget(), {
            state: 'installed' as ServiceWorkerState,
            postMessage: vi.fn(() => {
                waiting.state = 'redundant';
                waiting.dispatchEvent(new Event('statechange'));
            }),
        });
        vi.stubGlobal('navigator', {
            onLine: false,
            serviceWorker: Object.assign(new EventTarget(), {
                getRegistration: vi.fn(async () => ({ waiting })),
                controller: null,
            }),
        });
        const reload = vi.fn();

        await expect(requiredUpdateHardReload(reload)).rejects.toThrow('serve la connessione');

        expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
        expect(reload).not.toHaveBeenCalled();
        expect(readDeviceValueStrict('workout', 'guest')).not.toBeNull();
    });

    it('blocks required-update snapshot when the installed dataset belongs to another owner', async () => {
        app.state.dataOwner = 'user:a';
        const reload = vi.fn();
    
        await expect(requiredUpdateHardReload(reload)).rejects.toThrow('non attribuibile');
        expect(reload).not.toHaveBeenCalled();
        expect(ctx.disk.get(protectedDeviceKey('workout', 'guest'))).toBeUndefined();
    });
    
    it('still blocks update-required reload when the device-critical workout snapshot cannot be persisted', async () => {
        vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
        const reload = vi.fn();
    
        await expect(requiredUpdateHardReload(reload)).rejects.toBeInstanceOf(BrowserStorageError);
        expect(reload).not.toHaveBeenCalled();
    });

    it('blocks a required-update reload when another local persistence failure is already fenced', async () => {
        (app.state as typeof app.state & { localPersistenceBlocked?: boolean }).localPersistenceBlocked = true;
        const reload = vi.fn();

        await expect(requiredUpdateHardReload(reload)).rejects.toThrow('Aggiornamento fermato');
        expect(reload).not.toHaveBeenCalled();
    });

    it('rechecks local persistence after the asynchronous service worker update before reloading', async () => {
        vi.stubGlobal('navigator', {
            serviceWorker: {
                getRegistration: vi.fn(async () => {
                    (app.state as typeof app.state & { localPersistenceBlocked?: boolean }).localPersistenceBlocked = true;
                    return undefined;
                }),
            },
        });
        const reload = vi.fn();

        await expect(requiredUpdateHardReload(reload)).rejects.toThrow('Aggiornamento fermato');
        expect(reload).not.toHaveBeenCalled();
    });

    it('snapshots workout changes made during the asynchronous service worker update', async () => {
        const lateWorkout = { id: 'edited-during-update', exercises: [] };
        vi.stubGlobal('navigator', {
            serviceWorker: {
                getRegistration: vi.fn(async () => {
                    app.state.localWorkout = lateWorkout;
                    return undefined;
                }),
            },
        });
        const reload = vi.fn();

        await requiredUpdateHardReload(reload);

        expect(reload).toHaveBeenCalledOnce();
        expect(JSON.parse(readDeviceValueStrict('workout', 'guest')!)).toEqual(lateWorkout);
    });
    
    it('rejects a required-update reload if identity changes while the new Service Worker installs', async () => {
        const worker = Object.assign(new EventTarget(), {
            state: 'installing' as ServiceWorkerState,
            postMessage: vi.fn(() => {
                worker.state = 'activated';
                worker.dispatchEvent(new Event('statechange'));
            }),
        });
        const stateListener = vi.spyOn(worker, 'addEventListener');
        const registration = {
            waiting: null as ServiceWorker | null,
            installing: worker as unknown as ServiceWorker,
            update: vi.fn(async () => undefined),
        };
        vi.stubGlobal('navigator', {
            serviceWorker: Object.assign(new EventTarget(), {
                getRegistration: vi.fn(async () => registration),
                controller: null,
            }),
        });
    
        const reload = vi.fn();
        const pending = requiredUpdateHardReload(reload);
        await vi.waitFor(() => expect(stateListener).toHaveBeenCalledWith('statechange', expect.any(Function)));
        const storedWorkout = ctx.disk.get(protectedDeviceKey('workout', 'guest'));
        expect(storedWorkout).toMatch(/^tlb-sealed:/);
        expect(reload).not.toHaveBeenCalled();
    
        startGuestSession('replacement-guest');
        invalidateSession();
        registration.waiting = worker as unknown as ServiceWorker;
        worker.state = 'installed';
        worker.dispatchEvent(new Event('statechange'));
    
        await expect(pending).rejects.toThrow('Sessione cambiata');
        expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
        expect(reload).not.toHaveBeenCalled();
        expect(ctx.disk.get(protectedDeviceKey('workout', 'guest'))).toBe(storedWorkout);
    });
}
