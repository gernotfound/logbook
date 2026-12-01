import { describe, expect, it } from 'vitest';

describe('shared jsdom Web Locks fixture', () => {
    it('denies an ifAvailable contender immediately while preserving FIFO and unrelated keys', async () => {
        const name = 'thelogbook:editor:fixture-contention';
        let releaseHeld!: () => void;
        let signalHeld!: () => void;
        const held = new Promise<void>(resolve => { releaseHeld = resolve; });
        const entered = new Promise<void>(resolve => { signalHeld = resolve; });
        const order: string[] = [];
        const first = navigator.locks.request(name, { mode: 'exclusive' }, async lock => {
            expect(lock?.name).toBe(name);
            order.push('first');
            signalHeld();
            await held;
            return 'released';
        });
        await entered;
        try {
            const refused = await navigator.locks.request(name,
                { mode: 'exclusive', ifAvailable: true }, async lock => {
                    order.push('ifAvailable');
                    return lock === null;
                });
            expect(refused).toBe(true);
            expect(order).toEqual(['first', 'ifAvailable']);
            const queued = navigator.locks.request(name, { mode: 'exclusive' }, async lock => {
                expect(lock?.name).toBe(name);
                order.push('queued');
                return 'next';
            });
            await Promise.resolve();
            expect(order).toEqual(['first', 'ifAvailable']);
            expect(await navigator.locks.request('thelogbook:editor:other',
                { mode: 'exclusive', ifAvailable: true }, async lock => lock?.name)).toBe('thelogbook:editor:other');
            releaseHeld();
            expect(await first).toBe('released');
            expect(await queued).toBe('next');
            expect(order).toEqual(['first', 'ifAvailable', 'queued']);
            expect(await navigator.locks.request(name, { mode: 'exclusive', ifAvailable: true },
                async lock => lock?.name)).toBe(name);
        } finally {
            releaseHeld();
            await first;
        }
    });
});
