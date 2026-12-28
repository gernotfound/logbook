import { afterEach, describe, it, expect, vi } from 'vitest';
import { Exporter } from '../../src/lib/export';
import { createBackup, decodeShareImport } from '../../src/lib/backup';
import { useDialogStore } from '../../src/store/useDialogStore';
import { CURRENT_BACKUP_SCHEMA, CURRENT_DATA_SCHEMA, CURRENT_SYNC_PROTOCOL } from '../../src/lib/schemaEvolution';

afterEach(() => vi.restoreAllMocks());

describe('JSON Export/Import Logic', () => {
    it('refuses to import the rights-only cloud access JSON', () => {
        const rights = {
            format: 'thelogbook-cloud-rights-export', version: 1,
            type: 'rights-only', owner: 'user:k_' + 'A'.repeat(43),
            exportedAt: '2026-11-19T00:00:00.000Z',
            coverage: { scope: 'cloud-documents-still-readable', restorableBackup: false },
            cloud: { revision: 5, fenceEpoch: 1, consentRevision: 1 },
            documents: [{ path: '', dataSchemaVersion: CURRENT_DATA_SCHEMA,
                business: { profile: { height: '194' } }, sync: {} }],
        };
        expect(() => decodeShareImport(rights)).toThrow();
        // Even a forged current backup version must not turn rights-only
        // evidence into an importable file.
        expect(() => decodeShareImport({
            ...rights, version: CURRENT_BACKUP_SCHEMA,
            dataSchemaVersion: CURRENT_DATA_SCHEMA,
            syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
        })).toThrow();
    });

    it('does not import pre-withdrawal separate evidence', () => {
        const evidence = {
            format: 'thelogbook-prewithdrawal-evidence', version: 1,
            type: 'pre-withdrawal', owner: 'user:k_' + 'A'.repeat(43),
            exportedAt: '2026-11-19T00:00:00.000Z',
            cloud: { revision: 4, consentRevision: 1, fenceEpoch: 1,
                documents: [{ path: '', business: { profile: { height: '182' } } }] },
            device: { envelope: { pending: [{ seq: 2 }], data: { profile: { height: '193' } } },
                recovery: { 'draft:measurement:2026-11-19': '{"weight":"79"}' } },
        };
        expect(() => decodeShareImport(evidence)).toThrow();
        expect(() => decodeShareImport({
            ...evidence, version: CURRENT_BACKUP_SCHEMA,
            dataSchemaVersion: CURRENT_DATA_SCHEMA,
            syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
        })).toThrow();
    });

    it('keeps the native download blob URL alive past the anchor click', async () => {
        vi.useFakeTimers();
        try {
            const url = 'blob:logbook-export-test';
            const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue(url);
            const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
            const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
                expect(this.href).toContain(url);
                expect(revoke).not.toHaveBeenCalled();
            });

            const saved = await Exporter.downloadFile('backup.json', '{"valid":true}', 'application/json');
            expect(saved).toBe(true);
            expect(click).toHaveBeenCalledOnce();
            expect(create).toHaveBeenCalledOnce();
            expect(revoke).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(1000);
            expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
        } finally {
            vi.useRealTimers();
        }
    });

    it('releases the temporary URL and DOM link if the ordinary download click fails', async () => {
        const url = 'blob:blocked-regular-export';
        const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue(url);
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        let wasAttached = false;
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            wasAttached = this.isConnected;
            throw new Error('Browser rejected download');
        });

        await expect(Exporter.downloadFile('backup.json', '{}', 'application/json'))
            .rejects.toThrow('Browser rejected download');
        expect(wasAttached).toBe(true);
        expect(create).toHaveBeenCalledOnce();
        expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
        expect(document.querySelector('a[href="blob:blocked-regular-export"]')).toBeNull();
    });

    it('exportShareJson uses the current versioned envelope and contains only shared fields', async () => {
        const mockUserData: any = {
            profile: { dob: '2000-01-01' },
            library: [{ id: 'ex1', name: 'Panca', setsCount: 3, sets: [] }],
            routines: [{ id: 'r1', name: 'A', exercises: [] }],
            trainingCycles: [{
                id: 'c1',
                name: 'Ciclo 1',
                durationWeeks: 4,
                strategy: { intent: 'development', progressionFocus: 'volume', primaryMuscles: ['quads'] },
                routines: []
            }],
            history: [{ id: 'h1', date: '2023-01-01', routineName: 'A', exercises: [] }]
        };

        const downloadSpy = vi.spyOn(Exporter, 'downloadFile').mockResolvedValue(true);
        await Exporter.exportShareJson(mockUserData);

        const [, content] = downloadSpy.mock.calls[0];
        const parsed = JSON.parse(content);

        expect(parsed).toMatchObject({
            format: 'logbook-backup',
            version: CURRENT_BACKUP_SCHEMA,
            dataSchemaVersion: CURRENT_DATA_SCHEMA,
            syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
            type: 'share',
        });
        expect(parsed.userData.library.length).toBe(1);
        expect(parsed.userData.history).toBeUndefined();
        expect(parsed.userData.profile).toBeUndefined();
        expect(parsed.userData.trainingCycles[0].strategy).toEqual({
            intent: 'development',
            progressionFocus: 'volume',
            primaryMuscles: ['quads']
        });
    });

    it('exportBackupJson contains all fields, owner and independent versions', async () => {
        const mockUserData: any = {
            profile: { dob: '2000-01-01' },
            history: [{ id: 'h1', date: '2023-01-01', routineName: 'A', exercises: [] }]
        };

        const downloadSpy = vi.spyOn(Exporter, 'downloadFile').mockResolvedValue(true);
        await Exporter.exportBackupJson(mockUserData, { scope: 'device', months: [] });

        const [, content] = downloadSpy.mock.calls[0];
        const parsed = JSON.parse(content);

        expect(parsed.type).toBe('backup');
        expect(parsed.version).toBe(CURRENT_BACKUP_SCHEMA);
        expect(parsed.dataSchemaVersion).toBe(CURRENT_DATA_SCHEMA);
        expect(parsed.syncProtocolVersion).toBe(CURRENT_SYNC_PROTOCOL);
        expect(parsed.owner).toBe('guest');
        expect(parsed.coverage.scope).toBe('device');
        expect(parsed.userData.history.length).toBe(1);
        expect(parsed.userData.profile.dob).toBe('2000-01-01');
    });

    it('prepares a full JSON backup as a blob URL without launching a file picker or download', () => {
        const blobUrl = 'blob:https://example.test/backup';
        const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue(blobUrl);
        const downloadSpy = vi.spyOn(Exporter, 'downloadFile');
        const data: any = { profile: { dob: '2000-01-01' }, history: [] };
        const url = Exporter.prepareBackupJsonUrl(data,
            { scope: 'cloud-and-device', months: ['2026-09'] }, { envelope: { revision: 2 } });

        expect(url).toBe(blobUrl);
        expect(create).toHaveBeenCalledTimes(1);
        const blob = create.mock.calls[0][0] as Blob;
        expect(blob.type).toBe('application/json');
        expect(blob.size).toBeGreaterThan(0);
        expect(downloadSpy).not.toHaveBeenCalled();

    });

    it.each(['guest', 'user:alien456', null])('refuses a diary backup of owner %s without saving', async owner => {
        const payload = createBackup({ history: [{ id: 'h2' }] } as any, owner);
        const file = new File([JSON.stringify(payload)], "test.json", { type: "application/json" });
        const saveUserDataMock = vi.fn();
        const alertSpy = vi.spyOn(useDialogStore.getState(), 'showAlert');

        await expect(Exporter.importShareJson(file, saveUserDataMock)).rejects.toThrow();
        expect(saveUserDataMock).not.toHaveBeenCalled();
        expect(alertSpy).toHaveBeenCalledWith(expect.stringContaining('non può essere importato'));
    });

    it('exportShareJson with granular array applies dependency resolution', async () => {
        const mockUserData: any = {
            library: [
                { id: 'ex1', name: 'Squat', setsCount: 3, sets: [] },
                { id: 'ex2', name: 'Bench', setsCount: 3, sets: [] },
                { id: 'ex3', name: 'Deadlift', setsCount: 3, sets: [] }
            ],
            routines: [
                { id: 'r1', name: 'Legs', exercises: [{ exId: 'ex1' }] },
                { id: 'r2', name: 'Push', exercises: [{ exId: 'ex2' }] }
            ],
            trainingCycles: [
                { id: 'c1', name: 'Starting Strength', durationWeeks: 12, routines: [{ routineId: 'r1', frequencyPerWeek: 1 }, { routineId: 'r2', frequencyPerWeek: 1 }] }
            ]
        };

        const downloadSpy = vi.spyOn(Exporter, 'downloadFile').mockResolvedValue(true);
        await Exporter.exportShareJson(mockUserData, {
            exportTrainingCycles: ['c1'],
            exportRoutines: [],
            exportLibrary: []
        });

        const [, content] = downloadSpy.mock.calls[0];
        const parsed = JSON.parse(content).userData;

        expect(parsed.trainingCycles).toHaveLength(1);
        expect(parsed.trainingCycles[0].id).toBe('c1');
        expect(parsed.routines).toHaveLength(2);
        expect(parsed.routines.map((r: any) => r.id)).toEqual(expect.arrayContaining(['r1', 'r2']));
        expect(parsed.library).toHaveLength(2);
        expect(parsed.library.map((e: any) => e.id)).toEqual(expect.arrayContaining(['ex1', 'ex2']));
        expect(parsed.library.find((e: any) => e.id === 'ex3')).toBeUndefined();
    });

    it('exportShareJson with empty items and non-existent dependencies exports gracefully', async () => {
        const mockUserData: any = {
            library: [],
            routines: [{ id: 'empty_r', name: 'Empty Routine', exercises: [] }],
            trainingCycles: [{ id: 'broken_c', name: 'Broken', durationWeeks: 4, routines: [{ routineId: 'ghost_r', frequencyPerWeek: 1 }] }]
        };

        const downloadSpy = vi.spyOn(Exporter, 'downloadFile').mockResolvedValue(true);
        await Exporter.exportShareJson(mockUserData, {
            exportTrainingCycles: ['broken_c'],
            exportRoutines: ['empty_r'],
            exportLibrary: ['ghost_ex']
        });

        const [, content] = downloadSpy.mock.calls[0];
        const parsed = JSON.parse(content).userData;

        expect(parsed.trainingCycles).toHaveLength(1);
        expect(parsed.routines).toHaveLength(1);
        expect(parsed.library).toHaveLength(0);
    });
    it('shares selected data without cloning unrelated uncloneable health history', async () => {
        const userData: any = {
            library: [{ id: 'ex1', name: 'Squat' }],
            routines: [],
            trainingCycles: [],
            history: [{ id: 'private-session', fn: () => 'must never be cloned or shared' }],
        };
        const download = vi.spyOn(Exporter, 'downloadFile').mockResolvedValue(true);
        download.mockClear();

        await expect(Exporter.exportShareJson(userData)).resolves.toMatchObject({ libraryCount: 1 });
        const payload = JSON.parse(download.mock.lastCall![1]);
        expect(payload.userData).toEqual({
            library: [{ id: 'ex1', name: 'Squat' }], routines: [], trainingCycles: [],
        });
        expect(payload.coverage).toEqual({ scope: 'device', months: [] });
        expect(payload.owner).toBeNull();
    });

    it('rejects an oversized file before reading it', async () => {
        const file = new File(['{}'], 'huge.json', { type: 'application/json' });
        Object.defineProperty(file, 'size', { value: 64 * 1024 * 1024 + 1 });
        const readText = vi.spyOn(FileReader.prototype, 'readAsText');
        const save = vi.fn();
        await expect(Exporter.importShareJson(file, save)).rejects.toThrow('troppo grande');
        expect(readText).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('rejects malformed small JSON without invoking the durable save', async () => {
        const file = new File(['{"broken":'], 'invalid.json', { type: 'application/json' });
        const save = vi.fn();
        await expect(Exporter.importShareJson(file, save)).rejects.toThrow();
        expect(save).not.toHaveBeenCalled();
    });

    it('rejects a cancelled FileReader before parsing or committing', async () => {
        const file = new File(['{"unused":true}'], 'cancelled.json', { type: 'application/json' });
        const save = vi.fn();
        const reader = vi.spyOn(FileReader.prototype, 'readAsText').mockImplementation(function (this: FileReader) {
            queueMicrotask(() => this.dispatchEvent(new Event('abort')));
        });
        try {
            await expect(Exporter.importShareJson(file, save)).rejects.toThrow('La lettura del file è stata interrotta. I tuoi dati non sono cambiati. Sceglilo di nuovo.');
            expect(save).not.toHaveBeenCalled();
        } finally {
            reader.mockRestore();
        }
    });

});
