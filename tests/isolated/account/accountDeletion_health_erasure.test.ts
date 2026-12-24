import { describe, expect, it, vi } from 'vitest';
import { disk } from './accountDeletionFixture';
import { get } from 'idb-keyval';
import { purgeCompletedAccountLocalData } from '../../../src/lib/db/completedAccountLocalPurge';
import { resumeInterruptedLocalPurge } from '../../../src/lib/db/localPurgeRecovery';
import { beginLocalPurge, isLocalPurgePending } from '../../../src/lib/sync/localPurgeFence';

describe('Deletion: cross-owner local fences and interrupted purge', () => {
it('retains account ciphertext and shared drafts if a guest activates while waiting for the purge lock', async () => {
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const requested = new Promise<void>(resolve => { entered = resolve; });
    vi.stubGlobal('navigator', { locks: { request: async (_key: string, _opts: unknown, action: () => Promise<unknown>) => {
        entered();
        await waiting;
        return action();
    } } });
    const sharedKey = 'logbook:v2:user:b:draft:workout';
    disk.set(sharedKey, 'new-owner-workout');
    const work = purgeCompletedAccountLocalData('user:a');
    await requested;
    disk.set('logbook_is_guest', 'true');
    release();
    await expect(work).rejects.toThrow('La pulizia locale resta sospesa');
    expect(await get('logbook:v2:user:a')).toEqual({ original: 'recoverable' });
    expect(await get('logbook:v2:user:b')).toEqual({ original: 'other owner' });
    expect(disk.get(sharedKey)).toBe('new-owner-workout');
    expect(isLocalPurgePending('user:a')).toBe(false);
});

it('keeps an interrupted deletion fenced when a guest starts before retry', async () => {
    disk.set('logbook_is_guest', 'true');
    disk.set('logbook:v2:guest:draft:workout', 'guest-workout');
    await expect(purgeCompletedAccountLocalData('user:a')).rejects.toThrow('La pulizia locale resta sospesa');
    expect(await get('logbook:v2:user:a')).toEqual({ original: 'recoverable' });
    expect(disk.get('logbook:v2:guest:draft:workout')).toBe('guest-workout');
    expect(isLocalPurgePending('user:a')).toBe(false);
});

it('refuses to resume an old guest purge over a newly active guest generation', async () => {
    beginLocalPurge('guest');
    disk.set('logbook_is_guest', 'true');
    disk.set('logbook_guest_session_id_v1', 'new-guest-generation');
    disk.set('logbook:v2:guest:draft:measurement', 'new-guest-draft');

    await expect(resumeInterruptedLocalPurge('guest')).rejects.toThrow('La pulizia locale resta sospesa');

    expect(disk.get('logbook:v2:guest:draft:measurement')).toBe('new-guest-draft');
    expect(isLocalPurgePending('guest')).toBe(true);
});

it('completes a fenced owner purge while no guest is active', async () => {
    beginLocalPurge('user:a');

    await resumeInterruptedLocalPurge('user:a');

    expect(await get('logbook:v2:user:a')).toBeUndefined();
    expect(await get('logbook:v2:user:b')).toEqual({ original: 'other owner' });
    expect(isLocalPurgePending('user:a')).toBe(true);
});
});
