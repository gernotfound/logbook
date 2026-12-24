import { describe, expect, it, vi } from 'vitest';
import { setupBufferedWriterEvidence } from './bufferedWriterEvidenceFixture';
import { fireEvent } from '@testing-library/react';
import { deviceKey, protectedDeviceKey } from '../../../src/lib/sync/deviceStorage';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { readBufferedDraftSnapshot, writeBufferedDraft } from '../../../src/lib/sync/bufferedDraftEpoch';
import {
    createBufferedWriterIntentName, readBufferedWriterEvidence, writeBufferedWriterIntent,
} from '../../../src/lib/sync/bufferedDraftWriterIntent';
import { captureSession } from '../../../src/lib/sync/session';
import { useAppStore } from '../../../src/store/useAppStore';
import { localStorageMock } from '../../setup';
import { initialSetItem } from './bufferedRecoveryFixtures';

describe.each(['input', 'textarea'] as const)('Buffered writer evidence: independent ciphertext and concurrent writes (%s)', kind => {
    const { workoutId, draftName, mount, edited } = setupBufferedWriterEvidence(kind);

    it('retains both contenders even if a simultaneous shared overwrite loses one copy', async () => {
        const owner = captureSession().owner;
        await prepareUnlockedTestArchive(owner);
        const canonicalKey = protectedDeviceKey(draftName, owner);
        const a = createBufferedWriterIntentName();
        const b = createBufferedWriterIntentName();
        expect(a).not.toBe(b);
        writeBufferedWriterIntent(a, owner, draftName, 'Writer A private value', null);
        writeBufferedWriterIntent(b, owner, draftName, 'Writer B private value', null);

        // Deliberately force the shared-key lost-update outcome that localStorage
        // cannot prevent without CAS. Independent keys remain the evidence.
        writeBufferedDraft(draftName, owner, 'Writer A private value');
        writeBufferedDraft(draftName, owner, 'Writer B private value');
        expect(readBufferedDraftSnapshot(draftName, owner).value).toBe('Writer B private value');
        const names = [draftName, a, b];
        const ciphertexts = names.map(name => localStorage.getItem(protectedDeviceKey(name, owner)));
        expect(ciphertexts.every(raw => raw?.startsWith('tlb-sealed:v1:'))).toBe(true);
        names.forEach(name => expect(localStorage.getItem(deviceKey(name, owner))).toBeNull());
        expect(readBufferedWriterEvidence(owner, draftName).map(x => x.value).sort()).toEqual([
            'Writer A private value', 'Writer B private value',
        ]);

        const report = vi.spyOn(console, 'error').mockImplementation(() => {});
        const restore = mount(vi.fn(), 'new parent value');
        expect(edited(restore).value).toBe('new parent value');
        expect(useAppStore.getState().localPersistenceBlocked).toBe(true);
        expect(report).toHaveBeenCalled();
        expect(readBufferedWriterEvidence(owner, draftName)).toHaveLength(2);
        names.forEach((name, i) => expect(localStorage.getItem(protectedDeviceKey(name, owner))).toBe(ciphertexts[i]));
        expect(localStorage.getItem(canonicalKey)).toBe(ciphertexts[0]);
        restore.unmount();
    });

    it('never treats a private competing writer as absent when another tab compacts indexes', async () => {
        const owner = captureSession().owner;
        await prepareUnlockedTestArchive(owner);
        const unrelated = 'cross-tab:temporary-' + crypto.randomUUID();
        localStorage.setItem(unrelated, 'present');
        const a = createBufferedWriterIntentName();
        const b = createBufferedWriterIntentName();
        writeBufferedWriterIntent(a, owner, draftName, 'Writer A', null);
        writeBufferedWriterIntent(b, owner, draftName, 'Writer B', null);
        const aCipher = localStorage.getItem(protectedDeviceKey(a, owner));
        const bCipher = localStorage.getItem(protectedDeviceKey(b, owner));
        expect(aCipher).toMatch(/^tlb-sealed:v1:/);
        expect(bCipher).toMatch(/^tlb-sealed:v1:/);

        const originalKey = localStorageMock.key.getMockImplementation();
        if (!originalKey) throw new Error('Missing localStorage mock implementation');
        let compacted = false;
        localStorageMock.key.mockImplementation((index: number) => {
            const found = originalKey(index);
            if (!compacted && found === unrelated) {
                compacted = true;
                localStorage.removeItem(unrelated);
            }
            return found;
        });
        try {
            expect(() => readBufferedWriterEvidence(owner, draftName))
                .toThrow('Inventario copie bufferizzate');
        } finally {
            localStorageMock.key.mockImplementation(originalKey);
        }

        expect(compacted).toBe(true);
        expect(readBufferedWriterEvidence(owner, draftName).map(x => x.value).sort())
            .toEqual(['Writer A', 'Writer B']);
        expect(localStorage.getItem(protectedDeviceKey(a, owner))).toBe(aCipher);
        expect(localStorage.getItem(protectedDeviceKey(b, owner))).toBe(bCipher);
        expect(localStorage.getItem(deviceKey(a, owner))).toBeNull();
        expect(localStorage.getItem(deviceKey(b, owner))).toBeNull();
    });

    it('detects a competing writer added while authenticating the first witness', async () => {
        const owner = captureSession().owner;
        await prepareUnlockedTestArchive(owner);
        const first = createBufferedWriterIntentName();
        const second = createBufferedWriterIntentName();
        const original = writeBufferedWriterIntent(first, owner, draftName, 'Writer A', null);
        const ciphertext = localStorage.getItem(protectedDeviceKey(first, owner));
        expect(ciphertext).toMatch(/^tlb-sealed:v1:/);
        const originalGet = localStorageMock.getItem.getMockImplementation();
        if (!originalGet) throw new Error('Missing browser storage mock implementation');
        let inserted = false;
        localStorageMock.getItem.mockImplementation((key: string) => {
            const value = originalGet(key);
            if (!inserted && key === protectedDeviceKey(first, owner)) {
                inserted = true;
                writeBufferedWriterIntent(second, owner, draftName, 'Writer B', null);
            }
            return value;
        });
        try {
            expect(() => readBufferedWriterEvidence(owner, draftName))
                .toThrow('Copie bufferizzate o consenso cambiati');
        } finally {
            localStorageMock.getItem.mockImplementation(originalGet);
        }

        expect(inserted).toBe(true);
        expect(localStorage.getItem(protectedDeviceKey(first, owner))).toBe(ciphertext);
        expect(localStorage.getItem(protectedDeviceKey(second, owner))).toMatch(/^tlb-sealed:v1:/);
        expect(localStorage.getItem(deviceKey(first, owner))).toBeNull();
        expect(localStorage.getItem(deviceKey(second, owner))).toBeNull();
        expect(JSON.parse(original)).toMatchObject({ value: 'Writer A' });
        expect(readBufferedWriterEvidence(owner, draftName).map(x => x.value).sort())
            .toEqual(['Writer A', 'Writer B']);
        // Neither witness is removed or promoted into the business state.
    });

    it('keeps a successfully written independent draft when canonical storage fails', async () => {
        const owner = captureSession().owner;
        await prepareUnlockedTestArchive(owner);
        const canonicalKey = protectedDeviceKey(draftName, owner);
        const report = vi.spyOn(console, 'error').mockImplementation(() => {});
        localStorageMock.setItem.mockImplementation((key: string, value: string) => {
            if (key === canonicalKey) throw new DOMException('quota exceeded', 'QuotaExceededError');
            return initialSetItem(key, value);
        });
        const view = mount(vi.fn());
        fireEvent.change(edited(view), { target: { value: 'Retained private edit' } });
        expect(localStorage.getItem(canonicalKey)).toBeNull();
        expect(localStorage.getItem(deviceKey(draftName, owner))).toBeNull();
        const [witness] = readBufferedWriterEvidence(owner, draftName);
        expect(witness.value).toBe('Retained private edit');
        const ciphertext = localStorage.getItem(protectedDeviceKey(witness.name, owner));
        expect(ciphertext).toMatch(/^tlb-sealed:v1:/);
        expect(localStorage.getItem(deviceKey(witness.name, owner))).toBeNull();
        expect(useAppStore.getState().localPersistenceBlocked).toBe(true);
        view.unmount();
        expect(report).toHaveBeenCalled();
    });
});
