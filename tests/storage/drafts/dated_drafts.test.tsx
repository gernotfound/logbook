import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useNutritionMeasurements } from '../../../src/hooks/useNutritionMeasurements';
import { useAppStore } from '../../../src/store/useAppStore';
import { storageOwner } from '../../../src/lib/sync/session';
import { deviceKey, protectedDeviceKey, writeDeviceValue } from '../../../src/lib/sync/deviceStorage';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import {
    DatedDraftConflictError, readFencedDatedDraftImage, writeFencedDatedDraft,
} from '../../../src/lib/sync/datedDraftEpoch';
import { readDatedWriterEvidence } from '../../../src/lib/sync/datedDraftWriterIntent';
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
    expect(readDatedWriterEvidence(storageOwner(), 'draft:measurement:2026-09-11')).toEqual([]);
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
    expect(() => readFencedDatedDraftImage('draft:measurement:2026-09-11', owner).values)
        .toThrow('Provenienza della bozza locale non valida');
    expect(() => writeFencedDatedDraft('draft:measurement:2026-09-11', owner, { weight: '81' }))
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
        expect(() => readFencedDatedDraftImage(name, owner).values).toThrow('Archivio locale cifrato non valido');
        expect(() => writeFencedDatedDraft(name, owner, { weight: '71' }))
            .toThrow('Archivio locale cifrato non valido');
        expect(localStorage.getItem(key)).toBe(original);
    }
});

it('rejects stale replacement and cleanup of a dated draft in the same consent generation', async () => {
    const owner = storageOwner();
    const name = 'draft:sleep:2026-09-11';
    await prepareUnlockedTestArchive(owner);
    const sealedKey = protectedDeviceKey(name, owner);
    const first = writeFencedDatedDraft(name, owner, { sleepHours: '08:00', sleepDeep: '02:00' }, null);
    const firstCiphertext = localStorage.getItem(sealedKey);
    expect(firstCiphertext).toMatch(/^tlb-sealed:v1:/);
    expect(localStorage.getItem(deviceKey(name, owner))).toBeNull();
    expect(readFencedDatedDraftImage(name, owner).raw).toBe(first);
    const second = writeFencedDatedDraft(name, owner, { sleepHours: '07:30', sleepDeep: '01:45' }, first);
    expect(second).not.toBe(first);
    const secondCiphertext = localStorage.getItem(sealedKey);
    expect(secondCiphertext).toMatch(/^tlb-sealed:v1:/);
    expect(secondCiphertext).not.toBe(firstCiphertext);

    expect(() => writeFencedDatedDraft(name, owner, { sleepHours: '06:00' }, first))
        .toThrow(DatedDraftConflictError);
    expect(() => writeFencedDatedDraft(name, owner, null, first))
        .toThrow(DatedDraftConflictError);
    expect(readFencedDatedDraftImage(name, owner)).toEqual({
        values: { sleepHours: '07:30', sleepDeep: '01:45' }, raw: second,
    });
    expect(localStorage.getItem(sealedKey)).toBe(secondCiphertext);
    expect(localStorage.getItem(deviceKey(name, owner))).toBeNull();
});

it('prevents an absent → written → cleared ABA cycle from authorizing a stale form', async () => {
    const owner = storageOwner();
    const name = 'draft:sleep:2026-09-11';
    await prepareUnlockedTestArchive(owner);
    const sealedKey = protectedDeviceKey(name, owner);
    const staleRaw = readFencedDatedDraftImage(name, owner).raw;
    expect(staleRaw).toBeNull();
    const saved = writeFencedDatedDraft(name, owner, { sleepHours: '08:00' }, staleRaw);
    const cleared = writeFencedDatedDraft(name, owner, null, saved);
    const after = readFencedDatedDraftImage(name, owner);
    expect(after.values).toBeNull();
    expect(after.raw).toBe(cleared);
    expect(cleared).not.toBe(staleRaw);
    expect(() => writeFencedDatedDraft(name, owner, { sleepHours: '06:00' }, staleRaw))
        .toThrow(DatedDraftConflictError);
    expect(() => writeFencedDatedDraft(name, owner, null, staleRaw))
        .toThrow(DatedDraftConflictError);
    expect(readFencedDatedDraftImage(name, owner)).toEqual(after);
    expect(localStorage.getItem(sealedKey)).toMatch(/^tlb-sealed:v1:/);
    expect(localStorage.getItem(deviceKey(name, owner))).toBeNull();
});

it('uses a new revision even when identical values are written again', async () => {
    const owner = storageOwner();
    const name = 'draft:measurement:2026-09-11';
    await prepareUnlockedTestArchive(owner);
    const sealedKey = protectedDeviceKey(name, owner);
    const first = writeFencedDatedDraft(name, owner, { weight: '75' }, null);
    const second = writeFencedDatedDraft(name, owner, { weight: '75' }, first);
    expect(second).not.toBe(first);
    expect(() => writeFencedDatedDraft(name, owner, { weight: '76' }, first))
        .toThrow(DatedDraftConflictError);
    expect(readFencedDatedDraftImage(name, owner).values).toEqual({ weight: '75' });
    expect(localStorage.getItem(sealedKey)).toMatch(/^tlb-sealed:v1:/);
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
    expect(() => readFencedDatedDraftImage(name, owner)).toThrow('Provenienza');
    expect(() => writeFencedDatedDraft(name, owner, { sleepHours: '08:00' }))
        .toThrow('Provenienza');
    expect(localStorage.getItem(key)).toBe(originalCiphertext);
});
});
