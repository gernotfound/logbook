import { expect, test } from '../fixtures';
import { acceptKindeReplicaInitialConsent, loadKindeReplica, mountKindePlanning, readKindeSealedArchive, withdrawKindeReplicaHealthConsent, withKindeReplicaDevices } from './kindeReplicaFixture';

test('verifies first Kinde consent, interrupted encrypted journal, exact D1 receipt, a second profile and withdrawal', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeReplicaDevices(browser, async ({
        first, second, receipts, replicaCount, firstCommitStatuses, allowFirstCommit,
    }) => {
        expect(receipts()).toBe(0);
        expect(replicaCount()).toBe(0);
        await expect(loadKindeReplica(first)).rejects.toThrow();
        expect(replicaCount()).toBe(0);

        await mountKindePlanning(first);
        const confirmConsent = first.getByRole('button', { name: 'Conferma consenso' });
        await expect(confirmConsent).toBeDisabled();
        await expect(first.getByRole('button', { name: 'Apri archivio account' })).toHaveCount(0);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await expect(confirmConsent).toBeDisabled();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await confirmConsent.click();
        await expect(first.getByRole('button', { name: 'Apri archivio account' })).toBeVisible();
        expect(replicaCount()).toBe(0);
        expect(receipts()).toBe(0);
        await loadKindeReplica(first);
        await loadKindeReplica(second);
        expect(replicaCount()).toBe(2);
        const vaultControlKey = 'logbook:v2:user:k_' + 'T'.repeat(43) + ':secure-vault-control';
        const firstVault = await first.evaluate(key => localStorage.getItem(key), vaultControlKey);
        const secondVault = await second.evaluate(key => localStorage.getItem(key), vaultControlKey);
        expect(firstVault).toEqual(expect.any(String));
        expect(secondVault).toEqual(expect.any(String));
        expect(secondVault).not.toBe(firstVault);
        expect(await second.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile?.height))
            .toBeUndefined();

        expect(await first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '182' },
        }))).toEqual({ kind: 'local-pending', pendingCount: 1 });
        expect(firstCommitStatuses).toEqual([429]);
        const interrupted = await readKindeSealedArchive(first);
        await first.context().setOffline(true);
        await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(false);
        await expect(first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '189' },
        }))).rejects.toThrow();
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot())).toBeNull();
        expect(await readKindeSealedArchive(first)).toBe(interrupted);
        expect(receipts()).toBe(0);
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile?.height))
            .toBeUndefined();

        const raw = await readKindeSealedArchive(first);
        expect(raw).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));

        await first.context().setOffline(false);
        allowFirstCommit();
        await first.reload();
        expect(await first.evaluate(() => window.kindeReplicaFixture)).toBeUndefined();
        await loadKindeReplica(first);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile?.height))
            .toBe('182');
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile?.height))
            .toBe('182');
        expect(firstCommitStatuses).toEqual([429, 200]);
        expect(receipts()).toBe(1);

        await mountKindePlanning(second);
        await second.getByRole('button', { name: 'Apri impostazioni' }).click();
        await second.getByRole('button', { name: /Privacy/ }).click();
        await expect(second.getByRole('button', { name: 'Prepara backup JSON' })).toBeVisible();
        const withdraw = second.getByRole('button', { name: 'Revoca consenso e avvia cancellazione' });
        await expect(withdraw).toBeDisabled();
        await second.getByRole('checkbox', { name: /Confermo di voler revocare il consenso/ }).check();
        const receipt = second.waitForResponse(response => new URL(response.url()).pathname === '/v1/consent/withdraw'
            && response.request().method() === 'POST');
        await withdraw.click();
        const response = await receipt;
        expect(response.status()).toBe(200);
        expect(await response.json()).toEqual({
            status: 'withdrawn', revision: 1, fenceEpoch: 1, deletionStatus: 'pending',
        });
        await expect(second.getByText(/Le funzioni fitness sono sospese/)).toBeVisible();
        await expect(second.getByRole('button', { name: 'Apri archivio account' })).toHaveCount(0);
        expect(receipts()).toBe(1);
    }, { initialConsent: false, planningUi: true });
});

test('fences the old Kinde session while preserving and recovering its encrypted pending edit after same-owner reauthentication', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeReplicaDevices(browser, async ({
        first, second, receipts, firstCommitStatuses, allowFirstCommit, renewFirstSession, renewSecondSession,
    }) => {
        await expect(loadKindeReplica(first)).rejects.toThrow();
        expect(await acceptKindeReplicaInitialConsent(first)).toMatchObject({
            kind: 'consent-confirmed', principal: { healthConsentRevision: 1, fenceEpoch: 1 },
        });
        await loadKindeReplica(first);
        await loadKindeReplica(second);

        // The rejected cloud write must leave one encrypted operation in the
        // original device journal before another session receives a new cookie.
        expect(await first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '187' },
        }))).toEqual({ kind: 'local-pending', pendingCount: 1 });
        expect(firstCommitStatuses).toEqual([429]);
        expect(receipts()).toBe(0);
        const sealed = await readKindeSealedArchive(first);
        expect(sealed).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));

        await renewFirstSession();
        expect(await first.evaluate(() => window.kindeReplicaFixture!.isCurrent())).toBe(false);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot())).toBeNull();
        await expect(first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { neck: '39' },
        }))).rejects.toThrow();
        expect(await readKindeSealedArchive(first)).toBe(sealed);
        expect(receipts()).toBe(0);

        // The replacement session must revalidate consent/ADK, then replay
        // the saved journal rather than recreating the previous UI intent.
        allowFirstCommit();
        await loadKindeReplica(first);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile))
            .toMatchObject({ height: '187' });
        await expect(second.evaluate(async () => window.kindeReplicaFixture!.refresh())).rejects.toThrow();
        await renewSecondSession();
        await loadKindeReplica(second);
        expect(await second.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile))
            .toMatchObject({ height: '187' });
        expect(firstCommitStatuses).toEqual([429, 200]);
        expect(receipts()).toBe(1);
        expect(await second.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile?.neck))
            .toBeUndefined();
    }, { initialConsent: false });
});

test('never replays an interrupted Kinde journal after trusted health withdrawal on the other device', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeReplicaDevices(browser, async ({
        first, second, receipts, firstCommitStatuses, allowFirstCommit,
    }) => {
        await expect(loadKindeReplica(first)).rejects.toThrow();
        expect(await acceptKindeReplicaInitialConsent(first)).toMatchObject({
            kind: 'consent-confirmed', principal: { healthConsentRevision: 1, fenceEpoch: 1 },
        });
        await loadKindeReplica(first);
        await loadKindeReplica(second);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '188' },
        }))).toEqual({ kind: 'local-pending', pendingCount: 1 });
        expect(firstCommitStatuses).toEqual([429]);
        await first.context().setOffline(true);
        await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(false);
        allowFirstCommit();
        const sealed = await readKindeSealedArchive(first);
        expect(sealed).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
        expect(receipts()).toBe(0);

        // The second authenticated session performs a real consent withdrawal
        // through Worker/AuthGate/SQL, not a fixture-side status override.
        expect(await withdrawKindeReplicaHealthConsent(second)).toMatchObject({
            kind: 'withdrawal-recorded', deletionStatus: 'pending',
        });
        expect(await second.evaluate(() => window.kindeReplicaFixture!.snapshot())).toBeNull();
        await expect(second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { neck: '40' },
        }))).rejects.toThrow();

        // An offline device cannot learn about a remote revocation until it
        // reconnects. Its old ciphertext must NOT be acknowledged or erased.
        await first.context().setOffline(false);
        await expect(first.evaluate(() => window.kindeReplicaFixture!.refresh())).rejects.toThrow();
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot())).toBeNull();
        expect(await readKindeSealedArchive(first)).toBe(sealed);
        expect(receipts()).toBe(0);
        expect(firstCommitStatuses).toEqual([429]);

        await first.reload();
        await expect(loadKindeReplica(first)).rejects.toThrow();
        expect(await readKindeSealedArchive(first)).toBe(sealed);
        expect(receipts()).toBe(0);
    }, { initialConsent: false, enableWithdrawal: true });
});

test('recovers the original D1 receipt after both the commit reply and immediate receipt readback fail', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeReplicaDevices(browser, async ({
        first, second, receipts, firstCommitStatuses, allowFirstCommit,
    }) => {
        allowFirstCommit();
        expect(await first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '186' },
        }))).toEqual({ kind: 'local-pending', pendingCount: 1 });

        // SQL committed, but neither the reply nor the immediate receipt
        // readback reached the caller. The original journal stays durable.
        expect(firstCommitStatuses).toEqual([200]);
        expect(receipts()).toBe(1);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot())).toBeNull();
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile?.height))
            .toBe('186');

        await first.context().setOffline(true);
        await expect.poll(() => first.evaluate(() => window.kindeReplicaFixture!.isOfflinePendingCurrent())).toBe(true);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.isCurrent())).toBe(false);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot())).toBeNull();
        await first.context().setOffline(false);
        await first.reload();
        expect(await first.evaluate(() => window.kindeReplicaFixture)).toBeUndefined();
        await loadKindeReplica(first);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile?.height))
            .toBe('186');
        expect(receipts()).toBe(1);
        expect(firstCommitStatuses).toEqual([200]);

        // A subsequent distinct edit must use a NEW batch, not replay the
        // original semantic operation after its receipt has been recovered.
        expect(await first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { neck: '38' },
        }))).toEqual({ kind: 'cloud-acknowledged', operations: 1 });
        expect(receipts()).toBe(2);
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile))
            .toMatchObject({ height: '186', neck: '38' });
    }, { loseCommitAndReceiptReadback: true });
});

test('enforces four, five and six independent Kinde browser replicas, including a refused retry after reload', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeReplicaDevices(browser, async ({
        first, second, additionalDevice, replicaCount, mutationCount, receipts, allowFirstCommit,
    }) => {
        allowFirstCommit();
        expect(replicaCount()).toBe(2);
        expect(mutationCount()).toBe(2);

        const third = await additionalDevice();
        await loadKindeReplica(third);
        expect(replicaCount()).toBe(3);
        const fourth = await additionalDevice();
        await loadKindeReplica(fourth);
        expect(replicaCount()).toBe(4);
        const fifth = await additionalDevice();
        await loadKindeReplica(fifth);
        expect(replicaCount()).toBe(5);

        const registrations = mutationCount();
        expect(registrations).toBe(5);
        const sixth = await additionalDevice();
        await expect(loadKindeReplica(sixth)).rejects.toThrow('Limite di cinque repliche attive');
        expect(replicaCount()).toBe(5);
        expect(mutationCount()).toBe(registrations);
        expect(await sixth.evaluate(() => window.kindeReplicaFixture)).toBeUndefined();

        // A failed registration is not a membership grant. Reload and retry
        // must not quietly consume another slot or commit a new mutation.
        await sixth.reload();
        await expect(loadKindeReplica(sixth)).rejects.toThrow('Limite di cinque repliche attive');
        expect(replicaCount()).toBe(5);
        expect(mutationCount()).toBe(registrations);

        // Existing profiles retain their lease and can still exchange an
        // actual ciphertext-bound business receipt after the refusal.
        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '181' },
        }))).toEqual({ kind: 'cloud-acknowledged', operations: 1 });
        expect(await fifth.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile?.height))
            .toBe('181');
        expect(await first.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile?.height))
            .toBe('181');
        expect(receipts()).toBe(1);
        expect(replicaCount()).toBe(5);
        expect(mutationCount()).toBe(registrations);
    });
});
