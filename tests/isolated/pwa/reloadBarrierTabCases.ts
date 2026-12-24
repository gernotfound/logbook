import { it, expect } from 'vitest';
import type { UserData } from '../../../src/types';
import type { ReloadSuiteContext } from './reloadBarrier.test';

export function registerReloadTabCases(ctx: ReloadSuiteContext): void {
    const { app, parse, prepareForReload, commitLocal, readLocal, UserDataSchema, captureSession, isCurrentSession, markTabSnapshotClean, markTabSnapshotDirty, readTabSnapshotState } = ctx;

    it('preserves the first dirty baseline and returns defensive copies', () => {
        const session = captureSession();
        const base = parse(170);
        markTabSnapshotClean(session, base);
        markTabSnapshotDirty(session, base);
        markTabSnapshotDirty(session, parse(172));
        base.profile!.height = '190';
        const firstRead = readTabSnapshotState(session);
        expect(firstRead?.dirty).toBe(true);
        expect(firstRead?.base.profile?.height).toBe('170');
        if (firstRead?.base.profile) firstRead.base.profile.height = '199';
        expect(readTabSnapshotState(session)?.base.profile?.height).toBe('170');
    });
    
    
    it('invalidates a clean baseline when the consent withdrawal marker changes', () => {
        const before = captureSession();
        expect(readTabSnapshotState(before)?.dirty).toBe(false);
        ctx.disk.set('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        const after = captureSession();
        expect(after.epoch).toBe(before.epoch);
        expect(isCurrentSession(before)).toBe(false);
        expect(readTabSnapshotState(after)).toBeUndefined();
    });
    
    it('allows a clean guest snapshot to establish a new baseline after explicit reacceptance', () => {
        const original = { ...captureSession(), owner: 'guest', guestSessionId: 'guest-reaccept', consentMarker: 'withdrawn' };
        markTabSnapshotClean(original, parse(170));
        const reaccepted = { ...original, consentMarker: null };
        expect(readTabSnapshotState(reaccepted)).toBeUndefined();
        expect(() => markTabSnapshotDirty(reaccepted, parse(170))).not.toThrow();
        expect(readTabSnapshotState(reaccepted)?.base.profile?.height).toBe('170');
        expect(readTabSnapshotState(reaccepted)?.dirty).toBe(true);
        expect(readTabSnapshotState(original)).toBeUndefined();
    });
    
    it('does not confuse two guest generations sharing an owner and epoch', () => {
        const session = captureSession();
        const guestA = { ...session, owner: 'guest', guestSessionId: 'guest-a' };
        const guestB = { ...guestA, guestSessionId: 'guest-b' };
        markTabSnapshotClean(guestA, parse(170));
        markTabSnapshotDirty(guestA, parse(170));
        expect(readTabSnapshotState(guestA)?.dirty).toBe(true);
        expect(readTabSnapshotState(guestB)).toBeUndefined();
        markTabSnapshotClean(guestB, parse(171));
        expect(readTabSnapshotState(guestB)?.base.profile?.height).toBe('171');
        expect(readTabSnapshotState(guestA)).toBeUndefined();
    });
    
    
    it('repairs a lagging durable snapshot before reload', async () => {
        markTabSnapshotDirty(captureSession(), app.state.userData);
        app.state.userData = parse(171);
        app.flush.mockRejectedValue(new Error('offline'));
        await prepareForReload();
        const durable = await readLocal('guest');
        expect(durable?.data).toEqual(UserDataSchema.parse(app.state.userData));
        expect(durable?.pending.length).toBe(0);
    });
    
    
    it('does not erase a change written by another tab when this tab is clean and stale', async () => {
        const base = app.state.userData as UserData;
        const concurrent = UserDataSchema.parse({
            ...base,
            routines: [{ id: 'routine-a', name: 'Tab A', exercises: [] }],
        }) as unknown as UserData;
        await commitLocal('guest', concurrent, base);
        app.flush.mockRejectedValue(new Error('offline'));
    
        await prepareForReload();
    
        const durable = await readLocal('guest');
        expect(durable?.data.routines?.map(routine => routine.id)).toContain('routine-a');
        expect(durable?.pending.some(op => op.isDelete && op.path.includes('routine-a'))).toBe(false);
        expect(app.state.userData.routines?.map((routine: any) => routine.id)).toContain('routine-a');
    });

    it('preserves a concurrent change while durably replaying this tab local intent', async () => {
        const base = app.state.userData as UserData;
        markTabSnapshotDirty(captureSession(), base);
        app.state.userData = parse(171);
        const concurrent = UserDataSchema.parse({
            ...base,
            routines: [{ id: 'routine-a', name: 'Tab A', exercises: [] }],
        }) as unknown as UserData;
        await commitLocal('guest', concurrent, base);
        app.flush.mockRejectedValue(new Error('offline'));
    
        await prepareForReload();
    
        const durable = await readLocal('guest');
        expect(durable?.data.profile?.height).toBe('171');
        expect(durable?.data.routines?.map(routine => routine.id)).toContain('routine-a');
        expect(durable?.pending.some(op => op.isDelete && op.path.includes('routine-a'))).toBe(false);
    });
    
}
