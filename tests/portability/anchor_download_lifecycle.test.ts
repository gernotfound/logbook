import { afterEach, describe, expect, it, vi } from 'vitest';
import { Exporter } from '../../src/lib/export';
import { CURRENT_BACKUP_SCHEMA, CURRENT_DATA_SCHEMA, CURRENT_SYNC_PROTOCOL } from '../../src/lib/schemaEvolution';
import type { UserData } from '../../src/types';
import { emptyUserData } from '../setup';

afterEach(() => {
    vi.restoreAllMocks();
});

// Browsers without the save picker download through a temporary anchor.
describe('backup download through an anchor', () => {
    it('keeps the download URL alive after the click and labels the file with the guest owner', async () => {
        const userData: UserData = {
            ...structuredClone(emptyUserData),
            history: [{ id: 'unsynced-session', date: '2026-09-18', exercises: [] }],
        };
        let backupBlob!: Blob;
        vi.useFakeTimers();
        try {
            const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:logbook-test');
            const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
            let downloadedFilename = '';
            let downloadedHref = '';
            let clickedWhileAttached = false;
            vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
                downloadedFilename = this.download;
                downloadedHref = this.getAttribute('href') ?? '';
                clickedWhileAttached = this.isConnected;
                expect(revoke).not.toHaveBeenCalled();
            });

            expect(await Exporter.exportBackupJson(userData, { scope: 'device', months: [] })).toBe(true);

            expect(create).toHaveBeenCalledOnce();
            const created = create.mock.calls[0]?.[0];
            if (!(created instanceof Blob)) throw new Error('Il backup non contiene un Blob.');
            backupBlob = created;
            expect(backupBlob.type).toBe('application/json');
            expect(downloadedFilename).toBe('logbook_backup.json');
            expect(downloadedHref).toBe('blob:logbook-test');
            expect(clickedWhileAttached).toBe(true);
            expect(document.querySelector('a[download="logbook_backup.json"]')).toBeNull();

            await vi.advanceTimersByTimeAsync(999);
            expect(revoke).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:logbook-test');
        } finally {
            vi.useRealTimers();
        }

        const jsonText = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error ?? new Error('Lettura del backup non riuscita.'));
            reader.readAsText(backupBlob);
        });
        const backup: unknown = JSON.parse(jsonText);
        expect(backup).toMatchObject({
            format: 'logbook-backup',
            version: CURRENT_BACKUP_SCHEMA,
            dataSchemaVersion: CURRENT_DATA_SCHEMA,
            syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
            type: 'backup',
            owner: 'guest',
            coverage: { scope: 'device', months: [] },
        });
        expect(backup).toHaveProperty('userData', userData);
    });

    it('releases the Blob URL and anchor when the browser refuses the download', async () => {
        const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:blocked');
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
            throw new Error('Browser download denied');
        });
        await expect(Exporter.exportBackupJson(structuredClone(emptyUserData) as UserData))
            .rejects.toThrow('Browser download denied');
        expect(create).toHaveBeenCalledOnce();
        expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:blocked');
        expect(document.querySelector('a[href="blob:blocked"]')).toBeNull();
    });
});
