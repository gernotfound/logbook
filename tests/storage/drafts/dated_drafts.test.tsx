import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useNutritionMeasurements } from '../../../src/hooks/useNutritionMeasurements';
import { useAppStore } from '../../../src/store/useAppStore';
import { storageOwner } from '../../../src/lib/sync/session';
import { deviceKey, protectedDeviceKey, writeDeviceValue } from '../../../src/lib/sync/deviceStorage';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { readDatedDraft, writeDatedDraft } from '../../../src/lib/sync/datedDraftStorage';
import { withdrawGuestHealthConsent } from '../../../src/lib/healthConsent';
import { installDatedDraftFixtures } from './datedDraftFixtures';

installDatedDraftFixtures();

describe('Owner, consent revision and dated-draft fencing', () => {
it('uses the fenced store owner without rereading lifecycle ownership on rerender', () => {
    const getItem = vi.spyOn(localStorage, 'getItem');
    const hook = renderHook(() => useNutritionMeasurements('2026-09-11'));
    getItem.mockClear();

    hook.rerender();

    const lifecycleKeys = new Set(['logbook_is_guest', 'logbook_authenticated_owner']);
    expect(getItem.mock.calls.some(([key]) => lifecycleKeys.has(String(key)))).toBe(false);
});

it('fails closed instead of inferring an owner when userData is not owner-fenced', () => {
    const owner = storageOwner();
    useAppStore.setState({ dataOwner: null });
    const hook = renderHook(() => useNutritionMeasurements('2026-09-11'));
    act(() => hook.result.current.setWeight('75'));
    expect(hook.result.current.weight).toBe('');
    expect(localStorage.getItem(deviceKey('draft:measurement:2026-09-11', owner))).toBeNull();
});

it('never bypasses the health-consent write gate when persisting a dated draft', async () => {
    await prepareUnlockedTestArchive(storageOwner());
    const hook = renderHook(() => useNutritionMeasurements('2026-09-11'));
    withdrawGuestHealthConsent();
    act(() => hook.result.current.setWeight('75'));
    for (const key of [deviceKey, protectedDeviceKey]) {
        expect(localStorage.getItem(key('draft:measurement:2026-09-11', storageOwner()))).toBeNull();
    }
});

it('rejects an altered owner in a stamped draft without replacing it', async () => {
    await prepareUnlockedTestArchive('guest');
    const owner = 'guest';
    const name = 'draft:measurement:2026-09-11';
    const key = protectedDeviceKey(name, owner);
    const original = JSON.stringify({
        __logbookDatedDraft: 2, owner: 'user:foreign', revisionId: 'c'.repeat(32),
        values: { weight: '80' },
    });
    writeDeviceValue(name, original, owner);
    const originalCiphertext = localStorage.getItem(key);
    expect(() => readDatedDraft('draft:measurement:2026-09-11', owner).values)
        .toThrow('Provenienza della bozza locale non valida');
    expect(() => writeDatedDraft('draft:measurement:2026-09-11', owner, { weight: '81' }))
        .toThrow('Provenienza della bozza locale non valida');
    expect(localStorage.getItem(key)).toBe(originalCiphertext);
});

it('preserves unsupported pre-launch V1 and unwrapped drafts without reading or replacing them', () => {
    const owner = storageOwner();
    const name = 'draft:measurement:2026-09-11';
    const key = deviceKey(name, owner);
    for (const original of [
        JSON.stringify({ __logbookDatedDraft: 1, owner, consentRevision: 1, values: { weight: '70' } }),
        JSON.stringify({ weight: '70' }),
    ]) {
        localStorage.setItem(key, original);
        expect(() => readDatedDraft(name, owner).values).toThrow('Archivio locale cifrato non valido');
        expect(() => writeDatedDraft(name, owner, { weight: '71' }))
            .toThrow('Archivio locale cifrato non valido');
        expect(localStorage.getItem(key)).toBe(original);
    }
});

it('reads an earlier deletion marker as no draft and replaces it with the next edit', async () => {
    const owner = storageOwner();
    const name = 'draft:sleep:2026-09-11';
    await prepareUnlockedTestArchive(owner);
    writeDeviceValue(name, JSON.stringify({
        __logbookDatedDraft: 2, owner, revisionId: 'd'.repeat(32), values: null,
    }), owner);
    expect(readDatedDraft(name, owner).values).toBeNull();
    writeDatedDraft(name, owner, { sleepHours: '08:00' });
    expect(readDatedDraft(name, owner).values).toEqual({ sleepHours: '08:00' });
    writeDatedDraft(name, owner, null);
    expect(localStorage.getItem(protectedDeviceKey(name, owner))).toBeNull();
});

it('gives two identical writes a different revision', async () => {
    const owner = storageOwner();
    const name = 'draft:measurement:2026-09-11';
    await prepareUnlockedTestArchive(owner);
    const first = writeDatedDraft(name, owner, { weight: '75' });
    expect(writeDatedDraft(name, owner, { weight: '75' })).not.toBe(first);
    expect(readDatedDraft(name, owner).values).toEqual({ weight: '75' });
    expect(localStorage.getItem(protectedDeviceKey(name, owner))).toMatch(/^tlb-sealed:v1:/);
    expect(localStorage.getItem(deviceKey(name, owner))).toBeNull();
});

it('refuses malformed deletion-marker revisions without rewriting the original bytes', async () => {
    await prepareUnlockedTestArchive(storageOwner());
    const owner = storageOwner();
    const name = 'draft:sleep:2026-09-11';
    const key = protectedDeviceKey(name, owner);
    const tampered = JSON.stringify({
        __logbookDatedDraft: 2, owner, revisionId: 'not-random', values: null,
    });
    writeDeviceValue(name, tampered, owner);
    const originalCiphertext = localStorage.getItem(key);
    expect(() => readDatedDraft(name, owner)).toThrow('Provenienza');
    expect(() => writeDatedDraft(name, owner, { sleepHours: '08:00' }))
        .toThrow('Provenienza');
    expect(localStorage.getItem(key)).toBe(originalCiphertext);
});
});
