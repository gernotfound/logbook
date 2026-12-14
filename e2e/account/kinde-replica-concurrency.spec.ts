import { expect, test } from '../fixtures';
import { loadKindeReplica, withKindeReplicaDevices } from './kindeReplicaFixture';

test('recovers an interrupted online edit after a competing browser save and disconnect', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        expect(await first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '184' },
        }))).toEqual({ kind: 'local-pending', pendingCount: 1 });
        expect(firstCommitStatuses).toEqual([429]);
        await first.context().setOffline(true);
        await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(false);
        await expect(first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '185' },
        }))).rejects.toThrow();
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot())).toBeNull();
        expect(firstCommitStatuses).toEqual([429]);
        expect(receipts()).toBe(0);

        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { neck: '37' },
        }))).toEqual({ kind: 'cloud-acknowledged', operations: 1 });
        expect(await second.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile?.height)).toBeUndefined();
        expect(receipts()).toBe(1);

        await first.context().setOffline(false);
        allowFirstCommit();
        await first.reload();
        expect(await first.evaluate(() => window.kindeReplicaFixture)).toBeUndefined();
        await loadKindeReplica(first);
        const merged = { height: '184', neck: '37' };
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile)).toMatchObject(merged);
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile)).toMatchObject(merged);
        expect(firstCommitStatuses).toEqual([429, 409, 200]);
        expect(receipts()).toBe(2);
    });
});

test('suspends both Kinde tabs offline and requires fresh readiness before new writes', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        allowFirstCommit();
        const sibling = await first.context().newPage();
        await sibling.goto(first.url());
        await loadKindeReplica(sibling);

        await first.context().setOffline(true);
        await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(false);
        await expect.poll(() => sibling.evaluate(() => navigator.onLine)).toBe(false);
        const outcomes = await Promise.allSettled([
            first.evaluate(() => window.kindeReplicaFixture!.submit({
                type: 'profile.patch', patch: { height: '184' },
            })),
            sibling.evaluate(() => window.kindeReplicaFixture!.submit({
                type: 'profile.patch', patch: { neck: '37' },
            })),
        ]);
        expect(outcomes.map(outcome => outcome.status)).toEqual(['rejected', 'rejected']);
        expect(firstCommitStatuses).toEqual([]);
        expect(receipts()).toBe(0);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot())).toBeNull();
        expect(await sibling.evaluate(() => window.kindeReplicaFixture!.snapshot())).toBeNull();

        await first.context().setOffline(false);
        await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(true);
        await expect(first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '184' },
        }))).rejects.toThrow();
        await first.evaluate(() => window.kindeReplicaFixture!.refresh());
        expect(await first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '184' },
        }))).toMatchObject({ kind: 'cloud-acknowledged' });
        await sibling.evaluate(() => window.kindeReplicaFixture!.refresh());
        expect(await sibling.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { neck: '37' },
        }))).toMatchObject({ kind: 'cloud-acknowledged' });
        const merged = { height: '184', neck: '37' };
        expect(await first.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile)).toMatchObject(merged);
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile)).toMatchObject(merged);
        expect(firstCommitStatuses).toEqual([200, 200]);
        expect(receipts()).toBe(2);
    });
});

test('does not recreate a meal deleted on another Kinde device before an edit', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        allowFirstCommit();
        const date = '2026-11-20';
        const meal = { id: 'removed-meal', name: 'Riso', meal: 'Pranzo', quantity: 100,
            kcal: 100, carbs: 10, pro: 5, fat: 2 };
        expect(await second.evaluate(({ date, meal }) => window.kindeReplicaFixture!.submit({
            type: 'nutrition-meal.upsert', date, meal,
        }), { date, meal })).toMatchObject({ kind: 'cloud-acknowledged' });
        expect(await first.evaluate(async date =>
            (await window.kindeReplicaFixture!.refresh()).data.nutrition?.[date]?.meals, date)).toHaveLength(1);
        expect(await second.evaluate(({ date, mealId }) => window.kindeReplicaFixture!.submit({
            type: 'nutrition-meal.delete', date, mealId,
        }), { date, mealId: meal.id })).toMatchObject({ kind: 'cloud-acknowledged' });

        await expect(first.evaluate(({ date, mealId }) => window.kindeReplicaFixture!.submit({
            type: 'nutrition-meal.edit', date, mealId, quantity: 60,
        }), { date, mealId: meal.id })).rejects.toThrow('Alimento non più presente nella giornata');

        expect(await first.evaluate(async date =>
            (await window.kindeReplicaFixture!.refresh()).data.nutrition?.[date]?.meals ?? [], date)).toEqual([]);
        expect(firstCommitStatuses).toEqual([]);
        expect(receipts()).toBe(2);
    });
});

test('resumes a sealed Kinde edit after reload and another browser commit', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        expect(await first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '183' },
        }))).toEqual({ kind: 'local-pending', pendingCount: 1 });
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot())).toBeNull();
        expect(receipts()).toBe(0);

        await first.reload();
        expect(await first.evaluate(() => window.kindeReplicaFixture)).toBeUndefined();
        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { neck: '37' },
        }))).toEqual({ kind: 'cloud-acknowledged', operations: 1 });
        expect(await second.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile?.height)).toBeUndefined();
        expect(receipts()).toBe(1);

        allowFirstCommit();
        await loadKindeReplica(first);
        const merged = { height: '183', neck: '37' };
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile)).toMatchObject(merged);
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile)).toMatchObject(merged);
        expect(firstCommitStatuses).toEqual([429, 409, 200]);
        expect(receipts()).toBe(2);
    });
});

for (const concurrentWrites of [1, 2]) {
    test(`handles ${concurrentWrites} competing D1 writes before the first profile stages a batch`, async ({ browser }) => {
        await withKindeReplicaDevices(browser, async ({
            first, second, receipts, firstCommitStatuses, allowFirstCommit, beforeFirstDocumentRead,
        }) => {
            allowFirstCommit();
            const peerPatches = [{ neck: '37' }, { waist: '91' }].slice(0, concurrentWrites);
            for (const [index, patch] of peerPatches.entries()) {
                beforeFirstDocumentRead(async () => {
                    expect(receipts()).toBe(index);
                    expect(firstCommitStatuses).toEqual([]);
                    const saved = await second.evaluate(input => window.kindeReplicaFixture!.submit({
                        type: 'profile.patch', patch: input,
                    }), patch);
                    expect(saved).toEqual({ kind: 'cloud-acknowledged', operations: 1 });
                    expect(receipts()).toBe(index + 1);
                });
            }

            const outcome = await first.evaluate(() => window.kindeReplicaFixture!.submit({
                type: 'profile.patch', patch: { height: '183' },
            }));
            const merged = Object.assign({ height: '183' }, ...peerPatches);
            if (concurrentWrites === 1) {
                expect(outcome).toEqual({ kind: 'cloud-acknowledged', operations: 1 });
                expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile)).toMatchObject(merged);
            } else {
                expect(outcome).toEqual({ kind: 'local-pending', pendingCount: 1 });
                expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot())).toBeNull();
                expect(firstCommitStatuses).toEqual([]);
                expect(receipts()).toBe(concurrentWrites);
                await first.reload();
                await loadKindeReplica(first);
                expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile)).toMatchObject(merged);
            }
            expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile)).toMatchObject(merged);
            expect(firstCommitStatuses).toEqual([200]);
            expect(receipts()).toBe(concurrentWrites + 1);
        });
    });
}
