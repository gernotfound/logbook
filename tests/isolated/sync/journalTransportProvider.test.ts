import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserData } from '../../../src/types';

const sessionState = vi.hoisted(() => ({ owner: 'user:account-a', epoch: 1 }));
const guestStatus = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../../src/lib/sync/session', () => ({
    captureSession: () => ({ owner: sessionState.owner, epoch: sessionState.epoch }),
    isCurrentSession: (snapshot: { owner: string; epoch: number }) =>
        snapshot.owner === sessionState.owner && snapshot.epoch === sessionState.epoch,
}));
vi.mock('../../../src/lib/sync/guestJournalStatus', () => ({
    evaluateGuestJournal: async () => {
        guestStatus.calls += 1;
        return { ok: true, status: 'synced' as const };
    },
}));

import { installLegacyJournalWriter, saveOwnerJournal } from '../../../src/lib/sync/journalTransport';

const data = { profile: { height: '175' } } as UserData;
const acknowledged = { ok: true as const, status: 'synced' as const };
const mount = (writer: (state: UserData, revision?: number) => Promise<typeof acknowledged>) =>
    installLegacyJournalWriter(writer);

beforeEach(() => {
    sessionState.owner = 'user:account-a';
    sessionState.epoch += 1;
    guestStatus.calls = 0;
});

describe('retired Firebase journal writer lease', () => {
    it('never sends account writes without the mounted legacy provider', async () => {
        const outcome = await saveOwnerJournal(data, 7);
        expect(outcome).toMatchObject({ ok: false, status: 'failed' });
        expect(guestStatus.calls).toBe(0);
    });

    it('routes a guest only to its local journal, not to an installed Firebase writer', async () => {
        const writer = vi.fn(async () => acknowledged);
        const release = mount(writer);
        try {
            sessionState.owner = 'guest';
            expect(await saveOwnerJournal(data, 7)).toEqual(acknowledged);
            expect(guestStatus.calls).toBe(1);
            expect(writer).not.toHaveBeenCalled();
        } finally { release(); }
    });

    it('leases a single writer and refuses an unrelated provider until the last release', async () => {
        const writer = vi.fn(async () => acknowledged);
        const first = mount(writer);
        const second = mount(writer);
        try {
            expect(() => mount(async () => acknowledged)).toThrow('Writer legacy già associato');
            expect(await saveOwnerJournal(data, 7)).toEqual(acknowledged);
            first();
            expect(await saveOwnerJournal(data, 8)).toEqual(acknowledged);
            expect(writer).toHaveBeenCalledTimes(2);
            second();
            first();
            expect(await saveOwnerJournal(data)).toMatchObject({ ok: false, status: 'failed' });
        } finally { first(); second(); }
    });

    it('rejects a stale ACK after A→B→A even when the writer function is unchanged', async () => {
        let finish!: (value: typeof acknowledged) => void;
        const writer = vi.fn(() => new Promise<typeof acknowledged>(resolve => { finish = resolve; }));
        const release = mount(writer);
        try {
            const pending = saveOwnerJournal(data);
            sessionState.owner = 'user:account-b';
            sessionState.epoch += 1;
            sessionState.owner = 'user:account-a';
            sessionState.epoch += 1;
            finish(acknowledged);
            expect(await pending).toMatchObject({ ok: false, status: 'failed' });
            expect(writer).toHaveBeenCalledTimes(1);
        } finally { release(); }
    });

    it('does not accept an old response after the provider is unmounted and remounted', async () => {
        let finish!: (value: typeof acknowledged) => void;
        const writer = vi.fn()
            .mockImplementationOnce(() => new Promise<typeof acknowledged>(resolve => { finish = resolve; }))
            .mockResolvedValue(acknowledged);
        const oldRelease = mount(writer);
        const pending = saveOwnerJournal(data);
        oldRelease();
        const newRelease = mount(writer);
        try {
            finish(acknowledged);
            expect(await pending).toMatchObject({ ok: false, status: 'failed' });
            expect(await saveOwnerJournal(data)).toEqual(acknowledged);
        } finally { oldRelease(); newRelease(); }
    });

    it('preserves a rejected result and does not manufacture a remote acknowledgement', async () => {
        const writer = vi.fn(async () => { throw Object.assign(new Error('permission'), { code: 'permission-denied' }); });
        const release = mount(writer);
        try {
            expect(await saveOwnerJournal(data)).toMatchObject({ ok: false, status: 'rejected' });
            expect(writer).toHaveBeenCalledOnce();
        } finally { release(); }
    });
});
