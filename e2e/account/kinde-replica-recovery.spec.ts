import { expect, test } from '../fixtures';
import {
    acceptKindeReplicaInitialConsent, loadKindeReplica, mountKindePlanning, readKindeSealedArchive,
    closeKindeAccountArchive, openKindeAccountArchive, withdrawKindeReplicaHealthConsent, withKindeReplicaDevices,
} from './kindeReplicaFixture';
import type { DomainOperation } from '../../src/lib/sync/domainOperations';

test('verifies first Kinde consent, sealed offline journal, exact D1 receipt, a second profile and withdrawal', async ({ browser }) => {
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

        allowFirstCommit();
        await first.context().setOffline(true);
        await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(false);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '182' },
        }))).toEqual({ kind: 'local-pending', pendingCount: 1 });
        expect(firstCommitStatuses).toEqual([]);
        expect(receipts()).toBe(0);
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile?.height))
            .toBeUndefined();

        const raw = await readKindeSealedArchive(first);
        expect(raw).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));

        await first.context().setOffline(false);
        await first.reload();
        expect(await first.evaluate(() => window.kindeReplicaFixture)).toBeUndefined();
        await loadKindeReplica(first);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile?.height))
            .toBe('182');
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile?.height))
            .toBe('182');
        expect(firstCommitStatuses).toEqual([200]);
        expect(receipts()).toBe(1);

        await mountKindePlanning(second);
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
        first, second, receipts, firstCommitStatuses, allowFirstCommit, renewFirstSession,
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
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile))
            .toMatchObject({ height: '187' });
        expect(firstCommitStatuses).toEqual([429, 200]);
        expect(receipts()).toBe(1);
        expect(await second.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile?.neck))
            .toBeUndefined();
    }, { initialConsent: false });
});

test('never replays an offline Kinde journal after trusted health withdrawal on the other device', async ({ browser }) => {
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
        allowFirstCommit();

        await first.context().setOffline(true);
        await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(false);
        expect(await first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '188' },
        }))).toEqual({ kind: 'local-pending', pendingCount: 1 });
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
        expect(firstCommitStatuses).toEqual([]);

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

test('reads and deletes only the confirmed Kinde measurement, keeping meals and sleep on the other device', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        const date = '2026-10-17';
        expect(await second.evaluate(date => window.kindeReplicaFixture!.submit([
            { type: 'nutrition-day.patch', date, patch: { weight: 77.5, waist: 86, measurementTime: '07:50', sleepHours: '07:20' } },
            { type: 'activity-steps.set', date, steps: 4200 },
            { type: 'nutrition-meal.upsert', date, meal: {
                id: 'measurement-test-breakfast', name: 'Avena', meal: 'breakfast', quantity: 50,
                kcal: 240, carbs: 40, pro: 12, fat: 4,
            } },
        ]), date)).toMatchObject({ kind: 'cloud-acknowledged' });
        const before = receipts();

        await first.bringToFront();
        await mountKindePlanning(first);
        const history = first.getByRole('region', { name: 'Storico rilevazioni account' });
        await expect(history).toHaveCount(0);
        await openKindeAccountArchive(first, 'data', 'Storico');
        await expect(history.getByRole('heading', { name: 'Storico Dati' })).toBeVisible();
        await expect(history.locator('.history-calendar-grid')).toHaveCSS('display', 'grid');
        await history.getByRole('button', { name: 'Apri dettaglio del 17/10/2026' }).click();
        const detail = history.getByRole('dialog', { name: 'Dettaglio dati' });
        await expect(history.locator('.data-detail-layer')).toHaveCSS('position', 'fixed');
        await expect(detail.getByText('77,5 kg', { exact: true })).toBeVisible();
        await expect(detail.getByText('07:20', { exact: true })).toBeVisible();
        await expect(detail.getByRole('button', { name: 'Modifica' })).toHaveCount(0);
        await detail.getByRole('button', { name: 'Chiudi dettaglio' }).click();

        const requestDelete = async () => {
            await history.getByRole('button', { name: 'Opzioni' }).click();
            await history.getByRole('menuitem', { name: 'Elimina misurazione' }).click();
            return first.getByRole('alertdialog', { name: 'Conferma' });
        };
        await (await requestDelete()).getByRole('button', { name: 'Annulla' }).click();
        await expect(history.getByText('Misurazione · 07:50')).toBeVisible();
        expect(receipts()).toBe(before);
        await (await requestDelete()).getByRole('button', { name: 'Conferma' }).click();
        await expect.poll(() => firstCommitStatuses).toEqual([429]);
        await expect(history).toHaveCount(0);
        expect(receipts()).toBe(before);

        allowFirstCommit();
        await first.getByRole('button', { name: 'Verifica salvataggio' }).click();
        await expect(history.getByText('Dati giornalieri', { exact: true })).toBeVisible();
        await expect(history.getByText('Sonno 07:20', { exact: true })).toBeVisible();
        expect(firstCommitStatuses).toEqual([429, 200]);
        expect(receipts()).toBe(before + 1);

        const day = await second.evaluate(async date => (await window.kindeReplicaFixture!.refresh()).data.nutrition?.[date], date);
        expect(day).toMatchObject({ sleepHours: '07:20', steps: 4200, meals: [{ id: 'measurement-test-breakfast' }] });
        expect(day?.weight).toBeUndefined();
        expect(day?.waist).toBeUndefined();
        expect(day?.measurementTime).toBeUndefined();
    }, { planningUi: true });
});

test('recovers an encrypted Kinde routine draft after reload, then creates and edits it once', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        const exerciseId = 'editor-e2e-exercise';
        expect(await second.evaluate(id => window.kindeReplicaFixture!.submit({
            type: 'exercise.upsert', exercise: { id, name: 'Panca bozza', setsCount: 3, muscles: [], sets: [] },
        }), exerciseId)).toMatchObject({ kind: 'cloud-acknowledged' });
        const before = receipts();
        const title = 'Scheda recuperata';
        const draftSlot = `logbook:v2:user:k_${'T'.repeat(43)}:sealed:draft_routine`;
        const library = first.getByRole('region', { name: 'Schede allenamento account' });
        const editor = library.getByRole('region', { name: 'Bozza scheda account' });
        const open = async () => {
            await mountKindePlanning(first);
            await openKindeAccountArchive(first, 'training', 'Schede');
            await library.getByRole('button', { name: 'Crea o riprendi scheda' }).click();
        };
        await first.bringToFront();
        await open();
        await editor.getByRole('textbox', { name: 'Nome scheda' }).fill(title);
        const search = editor.getByRole('combobox', { name: 'Aggiungi esercizio' });
        await search.fill('Panca bozza');
        await editor.getByRole('option', { name: /Panca bozza/ }).click();
        await editor.getByRole('textbox', { name: /Serie/ }).fill('5');
        expect(await first.evaluate(({ draftSlot, title }) => {
            const raw = localStorage.getItem(draftSlot);
            return raw?.startsWith('tlb-sealed:v1:') && !raw.includes(title)
                && localStorage.getItem(draftSlot.replace(':sealed:', ':')) === null;
        }, { draftSlot, title })).toBe(true);
        expect(receipts()).toBe(before);

        await first.reload();
        await open();
        await expect(editor.getByRole('textbox', { name: 'Nome scheda' })).toHaveValue(title);
        await expect(editor.getByRole('textbox', { name: /Serie/ })).toHaveValue('5');
        await editor.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(() => firstCommitStatuses).toEqual([429]);
        await expect(first.getByRole('button', { name: 'Verifica salvataggio' })).toBeVisible();
        expect(await first.evaluate(key => localStorage.getItem(key), draftSlot)).toBeNull();
        expect(receipts()).toBe(before);
        allowFirstCommit();
        await first.getByRole('button', { name: 'Verifica salvataggio' }).click();
        await expect(library.getByText(title, { exact: true })).toBeVisible();

        await library.getByRole('button', { name: 'Opzioni' }).click();
        await library.getByRole('menuitem', { name: 'Modifica' }).click();
        await editor.getByRole('textbox', { name: 'Nome scheda' }).fill('Scheda aggiornata');
        await editor.getByRole('button', { name: 'Chiudi' }).click();
        await library.getByRole('button', { name: 'Crea o riprendi scheda' }).click();
        await expect(editor.getByRole('textbox', { name: 'Nome scheda' })).toHaveValue('Scheda aggiornata');
        await editor.getByRole('button', { name: 'Salva modifiche' }).click();
        await expect(library.getByText('Scheda aggiornata', { exact: true })).toBeVisible();
        expect(firstCommitStatuses).toEqual([429, 200, 200]);
        expect(receipts()).toBe(before + 2);
        expect(await first.evaluate(key => localStorage.getItem(key), draftSlot)).toBeNull();
        const other = await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.routines);
        expect(other).toHaveLength(1);
        expect(other?.[0]).toMatchObject({ name: 'Scheda aggiornata', exercises: [{ exId: exerciseId, setsCount: 5 }] });
    }, { planningUi: true });
});

test('a Kinde routine edit cannot recreate a routine after the local archive reconciles its deletion', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        const id = 'rtn-stale-edit-e2e';
        expect(await second.evaluate(id => window.kindeReplicaFixture!.submit({
            type: 'routine.upsert', routine: { id, name: 'Scheda originale', exercises: [] },
        }), id)).toMatchObject({ kind: 'cloud-acknowledged' });

        const snapshot = await first.evaluate(() => window.kindeReplicaFixture!.refresh());
        expect(snapshot.data.routines).toContainEqual(expect.objectContaining({ id, name: 'Scheda originale' }));
        const edit: DomainOperation = { type: 'routine.edit', id, name: 'Nome dall’editor', exercises: [] };
        const staleEdit = { ...edit, name: 'Modifica in ritardo' };
        allowFirstCommit();
        expect(await first.evaluate(edit => window.kindeReplicaFixture!.submit(edit), edit))
            .toMatchObject({ kind: 'cloud-acknowledged' });
        expect(firstCommitStatuses).toEqual([200]);

        const current = await second.evaluate(() => window.kindeReplicaFixture!.refresh());
        expect(current.data.routines).toContainEqual(expect.objectContaining({ id, name: edit.name }));
        expect(await second.evaluate(id => window.kindeReplicaFixture!.submit({ type: 'routine.delete', id }), id))
            .toMatchObject({ kind: 'cloud-acknowledged' });

        const afterDelete = await first.evaluate(() => window.kindeReplicaFixture!.refresh());
        expect(afterDelete.data.routines?.map(routine => routine.id)).not.toContain(id);
        const beforeRejectedEdit = receipts();
        const failure = await first.evaluate(async edit => {
            try {
                await window.kindeReplicaFixture!.submit(edit);
                return null;
            } catch (error) {
                return error instanceof Error ? error.message : String(error);
            }
        }, staleEdit);
        expect(failure).toContain('Routine non trovata');
        expect(firstCommitStatuses).toEqual([200]);
        expect(receipts()).toBe(beforeRejectedEdit);

        const observed = await first.evaluate(() => window.kindeReplicaFixture!.refresh());
        expect(observed.data.routines?.map(routine => routine.id)).not.toContain(id);
        expect(receipts()).toBe(beforeRejectedEdit);
    });
});

test('reads owner-scoped Kinde routines without legacy actions or a new D1 receipt', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses }) => {
        const seed = await second.evaluate(() => window.kindeReplicaFixture!.submit([
            { type: 'exercise.upsert', exercise: {
                id: 'routine-ex', name: 'Squat Kinde', setsCount: 1,
                muscles: [], secondaryMuscles: [], sets: [],
            } },
            { type: 'routine.upsert', routine: {
                id: 'rtn-kinde', name: 'Scheda Kinde',
                exercises: [{ exId: 'routine-ex', setsCount: 3, minReps: 6, maxReps: 10 }],
            } },
        ]));
        expect(seed).toMatchObject({ kind: 'cloud-acknowledged' });
        const initialReceipts = receipts();

        await first.bringToFront();
        await mountKindePlanning(first);
        const library = first.getByRole('region', { name: 'Schede allenamento account' });
        await expect(library).toHaveCount(0);
        await openKindeAccountArchive(first, 'training', 'Schede');
        await expect(library).toBeVisible();
        await expect(library.getByText('Scheda Kinde')).toBeVisible();
        await library.getByRole('button', { name: 'Opzioni' }).click();
        await expect(library.getByRole('menuitem', { name: 'Modifica' })).toBeVisible();
        await expect(library.getByRole('menuitem', { name: 'Duplica' })).toBeVisible();
        await expect(library.getByRole('menuitem', { name: 'Elimina' })).toBeVisible();
        await library.getByRole('button', { name: 'Opzioni' }).click();

        await library.getByRole('button', { name: /Apri scheda/ }).click();
        await expect(library.getByText('Squat Kinde')).toBeVisible();
        await expect(library.getByText('3 × 6–10')).toBeVisible();

        await library.getByRole('searchbox', { name: 'Cerca scheda per nome' }).fill('non presente');
        await expect(library.getByText('Nessuna scheda trovata.')).toBeVisible();
        await library.getByRole('button', { name: 'Cancella ricerca' }).click();
        await expect(library.getByText('Scheda Kinde')).toBeVisible();
        expect(firstCommitStatuses).toEqual([]);
        expect(receipts()).toBe(initialReceipts);

        await closeKindeAccountArchive(first);
        await expect(library).toHaveCount(0);
    }, { planningUi: true });
});

test('duplicates a Kinde routine from the verified archive and replicates it once to a second device', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit([
            { type: 'exercise.upsert', exercise: {
                id: 'clone-ex', name: 'Squat da duplicare', setsCount: 1,
                muscles: [], secondaryMuscles: [], sets: [],
            } },
            { type: 'routine.upsert', routine: {
                id: 'clone-original', name: 'Programma Kinde',
                exercises: [{ exId: 'clone-ex', setsCount: 3, minReps: 8, maxReps: 12 }],
            } },
        ]))).toMatchObject({ kind: 'cloud-acknowledged' });
        const before = receipts();
        await first.bringToFront();
        await mountKindePlanning(first);
        await openKindeAccountArchive(first, 'training', 'Schede');
        const library = first.getByRole('region', { name: 'Schede allenamento account' });
        await expect(library.getByText('Programma Kinde')).toBeVisible();

        // This fixture intentionally rejects the first write with HTTP 429 unless
        // explicitly enabled. Here the test proves a successful verified receipt.
        allowFirstCommit();
        await library.getByRole('button', { name: 'Opzioni' }).click();
        await library.getByRole('menuitem', { name: 'Duplica' }).click();
        await expect(library.getByText('Programma Kinde - 1')).toBeVisible();
        expect(firstCommitStatuses).toEqual([200]);
        expect(receipts()).toBe(before + 1);

        const observed = await second.evaluate(async () =>
            (await window.kindeReplicaFixture!.refresh()).data.routines);
        expect(observed).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'clone-original', name: 'Programma Kinde' }),
            expect.objectContaining({ name: 'Programma Kinde - 1',
                exercises: [{ exId: 'clone-ex', setsCount: 3, minReps: 8, maxReps: 12 }] }),
        ]));
        expect(observed?.map(r => r.id)).toHaveLength(2);
        expect(observed?.[0].id).not.toBe(observed?.[1].id);
    }, { planningUi: true });
});

test('recovers a duplicated Kinde routine from the pending journal after reload without a second intent', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'routine.upsert', routine: {
                id: 'retry-original', name: 'Scheda da recuperare',
                exercises: [],
            },
        }))).toMatchObject({ kind: 'cloud-acknowledged' });
        const before = receipts();

        await first.bringToFront();
        await mountKindePlanning(first);
        await openKindeAccountArchive(first, 'training', 'Schede');
        const library = first.getByRole('region', { name: 'Schede allenamento account' });
        await library.getByRole('button', { name: 'Opzioni' }).click();
        await library.getByRole('menuitem', { name: 'Duplica' }).click();

        await expect(first.getByRole('button', { name: 'Verifica salvataggio' })).toBeVisible();
        await expect(library).toHaveCount(0);
        expect(firstCommitStatuses).toEqual([429]);
        expect(receipts()).toBe(before);
        const prior = await second.evaluate(async () =>
            (await window.kindeReplicaFixture!.refresh()).data.routines?.map(item => item.name));
        expect(prior).toEqual(['Scheda da recuperare']);

        // The pending operation must survive a fresh document; recovery may
        // drain the original journal but must not repeat the duplicate action.
        await first.reload();
        expect(receipts()).toBe(before);
        allowFirstCommit();
        await mountKindePlanning(first);
        await openKindeAccountArchive(first, 'training', 'Schede');
        await expect(library.getByText('Scheda da recuperare - 1')).toBeVisible();
        expect(firstCommitStatuses).toEqual([429, 200]);
        expect(receipts()).toBe(before + 1);
        const final = await second.evaluate(async () =>
            (await window.kindeReplicaFixture!.refresh()).data.routines?.map(item => item.name));
        expect(final).toEqual(expect.arrayContaining(['Scheda da recuperare', 'Scheda da recuperare - 1']));
        expect(final).toHaveLength(2);
    }, { planningUi: true });
});

test('reads Kinde training history and report without writing another owner\'s data', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses }) => {
        const saved = await second.evaluate(() => window.kindeReplicaFixture!.submit([
            { type: 'exercise.upsert', exercise: {
                id: 'history-ex', name: 'Squat Kinde', setsCount: 1, muscles: [], secondaryMuscles: [], sets: [],
            } },
            { type: 'history.upsert', workout: {
                id: 'history-2026', date: '2026-11-20', routineName: 'Sessione Kinde',
                globalStartTime: Date.UTC(2026, 10, 20, 11),
                globalEndTime: Date.UTC(2026, 10, 20, 11, 45),
                exercises: [{ id: 'history-ex-instance', exId: 'history-ex', sessionNote: '',
                    sets: [{ id: 'history-set', kg: '40', reps: '10', done: true }] }],
            } },
        ]));
        expect(saved).toMatchObject({ kind: 'cloud-acknowledged' });
        const initialReceipts = receipts();

        await first.bringToFront();
        await mountKindePlanning(first);
        const history = first.getByRole('heading', { name: 'Storico allenamenti' });
        await expect(history).toHaveCount(0);
        await openKindeAccountArchive(first, 'training', 'Storico');
        await expect(history).toBeVisible();
        const card = first.getByRole('button', { name: 'Apri il dettaglio di Sessione Kinde' });
        await expect(card).toBeVisible();

        await first.getByRole('button', { name: 'Opzioni' }).click();
        await expect(first.getByRole('menuitem', { name: 'Vedi report' })).toBeVisible();
        await expect(first.getByRole('menuitem', { name: 'Elimina allenamento' })).toBeVisible();
        await expect(first.getByRole('menuitem', { name: 'Modifica allenamento' })).toBeVisible();
        await card.click();
        const report = first.getByRole('dialog', { name: 'Sessione Kinde' });
        await expect(report).toBeVisible();
        await expect(report.getByText('Squat Kinde')).toBeVisible();
        await report.getByRole('button', { name: 'Chiudi', exact: true }).click();
        await expect(report).toHaveCount(0);

        expect(receipts()).toBe(initialReceipts);
        expect(firstCommitStatuses).toEqual([]);
        await closeKindeAccountArchive(first);
        await expect(history).toHaveCount(0);
    }, { planningUi: true });
});

test('keeps a biometric edit pending until the Kinde journal is verified', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        await first.bringToFront();
        await mountKindePlanning(first);
        const height = first.getByLabel(/^Altezza/);
        const pending = first.getByText('Conferma cloud in attesa', { exact: false });
        const restore = first.getByRole('heading', { name: 'Ripristina backup account' });
        await expect(height).toHaveCount(0);
        await expect(restore).toBeVisible();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await height.fill('184');
        await expect(restore).toHaveCount(0);
        // The other device changes a different biometric field after the first
        // device captured its snapshot. Saving height must preserve that edit.
        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { gender: 'F' },
        }))).toMatchObject({ kind: 'cloud-acknowledged' });
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();

        await expect(pending).toBeVisible();
        await expect(height).toHaveCount(0);
        expect(firstCommitStatuses).toEqual([429]);
        expect(receipts()).toBe(1);

        allowFirstCommit();
        await first.getByRole('button', { name: 'Verifica salvataggio' }).click();
        await expect(height).toHaveValue('184');
        await expect(pending).toHaveCount(0);
        expect(firstCommitStatuses).toEqual([429, 200]);
        expect(receipts()).toBe(2);
        expect(await second.evaluate(async () =>
            (await window.kindeReplicaFixture!.refresh()).data.profile)).toMatchObject({ height: '184', gender: 'F' });

        await closeKindeAccountArchive(first);
        await expect(height).toHaveCount(0);
        await expect(restore).toBeVisible();
    }, { planningUi: true });
});

test('reconciles nutrition planning from the Kinde form and replicates it to a second profile', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        const seed = await second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'nutrition-day.patch', date: '2026-11-20', patch: { weight: 78 },
        }));
        expect(seed).toMatchObject({ kind: 'cloud-acknowledged' });
        expect(receipts()).toBe(1);

        await first.bringToFront();
        await mountKindePlanning(first);
        const save = first.getByRole('button', { name: 'Salva pianificazione' });
        const restore = first.getByRole('heading', { name: 'Ripristina backup account' });
        await expect(save).toHaveCount(0);
        await expect(restore).toBeVisible();
        await openKindeAccountArchive(first, 'nutrition', 'Pianificazione');
        await first.getByLabel(/Giorni ON/).fill('3');
        await expect(restore).toHaveCount(0);
        await first.getByRole('textbox', { name: /Note/ }).fill('Pianificazione sintetica');
        await save.click();
        const pending = first.getByText('Conferma cloud in attesa', { exact: false });
        await expect(pending).toBeVisible();
        await expect(save).toHaveCount(0);
        expect(firstCommitStatuses).toEqual([429]);
        expect(receipts()).toBe(1);

        allowFirstCommit();
        await first.getByRole('button', { name: 'Verifica salvataggio' }).click();
        await expect(first.getByRole('textbox', { name: /Note/ })).toHaveValue('Pianificazione sintetica');
        await expect(pending).toHaveCount(0);
        expect(firstCommitStatuses).toEqual([429, 200]);
        expect(receipts()).toBe(2);

        const observed = await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data);
        expect(observed.nutritionPlanning).toMatchObject({
            onDaysCount: 3, weight: 78, notes: 'Pianificazione sintetica',
        });
        expect(observed.nutritionPlanningOrigin).toBe('user-edited');

        await closeKindeAccountArchive(first);
        await expect(save).toHaveCount(0);
        await expect(restore).toBeVisible();
    }, { planningUi: true });
});

test('adds, edits and removes a meal through the Kinde diary on the selected day', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        const foodName = 'Riso della fixture';
        expect(await second.evaluate(name => window.kindeReplicaFixture!.submit({
            type: 'food.upsert',
            food: { id: 'rice-fixture', name, baseQty: 100, unit: 'g', kcal: 350, carbs: 75, pro: 7, fat: 1 },
        }), foodName)).toMatchObject({ kind: 'cloud-acknowledged' });
        const yesterday = await first.evaluate(() => {
            const date = new Date();
            date.setDate(date.getDate() - 1);
            const twoDigits = (value: number) => String(value).padStart(2, '0');
            return [date.getFullYear(), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())].join('-');
        });
        await first.bringToFront();
        await mountKindePlanning(first);
        const diary = first.getByRole('region', { name: 'Diario pasti' });
        await expect(diary).toHaveCount(0);
        await openKindeAccountArchive(first, 'nutrition', 'Diario e alimenti');
        await diary.getByRole('button', { name: /Giorno precedente/ }).click();
        await diary.getByRole('searchbox', { name: 'Cerca alimento' }).fill(foodName);
        await diary.getByRole('button', { name: `Aggiungi ${foodName} a Pranzo` }).click();

        const pending = first.getByText('Conferma cloud in attesa', { exact: false });
        await expect(pending).toBeVisible();
        await expect(diary).toHaveCount(0);
        expect(firstCommitStatuses).toEqual([429]);
        expect(receipts()).toBe(1);

        allowFirstCommit();
        await first.getByRole('button', { name: 'Verifica salvataggio' }).click();
        const edit = diary.getByRole('button', { name: `Modifica porzione di ${foodName}` });
        await expect(edit).toBeVisible();
        await expect(pending).toHaveCount(0);
        expect(receipts()).toBe(2);
        await edit.click();
        await diary.getByRole('spinbutton', { name: /Quantità/ }).fill('60');
        await diary.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect(edit).toContainText('60g');

        const readMeals = () => second.evaluate(async date =>
            (await window.kindeReplicaFixture!.refresh()).data.nutrition?.[date]?.meals ?? [], yesterday);
        expect(await readMeals()).toMatchObject([{ name: foodName, meal: 'Pranzo', quantity: 60 }]);
        expect(receipts()).toBe(3);

        await diary.getByRole('button', { name: `Rimuovi ${foodName}` }).click();
        await expect(diary).toBeVisible();
        await expect(edit).toHaveCount(0);
        expect(await readMeals()).toEqual([]);
        expect(firstCommitStatuses).toEqual([429, 200, 200, 200]);
        expect(receipts()).toBe(4);
    }, { planningUi: true });
});

test('reads Kinde meal history and opens the selected day without a write', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses }) => {
        expect(await second.evaluate(() => {
            const meal = { meal: 'Pranzo', quantity: 100, kcal: 90, carbs: 3, pro: 2, fat: 1 };
            return window.kindeReplicaFixture!.submit([
                { type: 'nutrition-meal.upsert', date: '2026-09-13', meal: { ...meal, id: 'older', name: 'Pasto precedente' } },
                { type: 'nutrition-meal.upsert', date: '2026-09-15', meal: { ...meal, id: 'latest', name: 'Pasto recente' } },
                { type: 'nutrition-day.patch', date: '2026-09-16', patch: { weight: 78 } },
            ]);
        })).toMatchObject({ kind: 'cloud-acknowledged' });
        const initialReceipts = receipts();

        await first.bringToFront();
        await mountKindePlanning(first);
        const diary = first.getByRole('region', { name: 'Diario pasti' });
        await expect(diary).toHaveCount(0);
        await openKindeAccountArchive(first, 'nutrition', 'Diario e alimenti');
        await diary.getByRole('tab', { name: 'Storico' }).click();
        const days = diary.getByRole('button', { name: /^Apri il diario del/ });
        await expect(days).toHaveCount(2);
        await days.first().press('Enter');
        await expect(diary.getByRole('tab', { name: 'Pasti' })).toBeFocused();
        await expect(diary.getByRole('button', { name: 'Modifica porzione di Pasto recente' })).toBeVisible();
        await expect(diary.getByRole('button', { name: 'Modifica porzione di Pasto precedente' })).toHaveCount(0);

        await diary.getByRole('tab', { name: 'Storico' }).click();
        await days.last().click();
        await expect(diary.getByRole('button', { name: 'Modifica porzione di Pasto precedente' })).toBeVisible();
        expect(receipts()).toBe(initialReceipts);
        expect(firstCommitStatuses).toEqual([]);

        await closeKindeAccountArchive(first);
        await expect(diary).toHaveCount(0);
    }, { planningUi: true });
});

test('manages supplements and dated intakes through the Kinde archive', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'supplement.upsert', supplement: { id: 'magnesium', name: 'Magnesio fixture', unit: 'mg' },
        }))).toMatchObject({ kind: 'cloud-acknowledged' });
        const yesterday = await first.evaluate(() => {
            const date = new Date();
            date.setDate(date.getDate() - 1);
            const pad = (value: number) => String(value).padStart(2, '0');
            return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
        });
        await first.bringToFront();
        await mountKindePlanning(first);
        const diary = first.getByRole('region', { name: 'Diario pasti' });
        await expect(diary).toHaveCount(0);
        await openKindeAccountArchive(first, 'nutrition', 'Diario e alimenti');
        await diary.getByRole('tab', { name: 'Integratori' }).click();
        const panel = diary.getByRole('tabpanel', { name: 'Integratori' });
        await panel.getByRole('button', { name: /Giorno precedente/ }).click();
        const magnesiumInput = panel.getByRole('spinbutton', { name: 'Quantità assunzione Magnesio fixture' });
        await magnesiumInput.fill('200');
        await panel.getByRole('button', { name: /Nuovo integratore/ }).click();
        await panel.getByLabel('Nome integratore').fill('Creatina fixture');
        await panel.getByLabel('Dose singola (opzionale)').fill('3');
        await panel.getByRole('button', { name: 'Salva', exact: true }).click();
        const pending = first.getByText('Conferma cloud in attesa', { exact: false });
        await expect(pending).toBeVisible();
        await expect(diary).toHaveCount(0);
        expect(firstCommitStatuses).toEqual([429]);
        expect(receipts()).toBe(1);

        allowFirstCommit();
        await first.getByRole('button', { name: 'Verifica salvataggio' }).click();
        const creatine = panel.getByRole('article', { name: 'Creatina fixture', exact: true });
        await expect(creatine).toBeVisible();
        await expect(magnesiumInput).toHaveValue('200');
        await expect(panel.getByRole('heading', { name: 'Crea nuovo integratore' })).toHaveCount(0);
        await expect(pending).toHaveCount(0);
        expect(receipts()).toBe(2);

        await creatine.getByRole('button', { name: 'Opzioni' }).click();
        await first.getByRole('menuitem', { name: 'Modifica' }).click();
        await panel.getByLabel('Dose target giornaliera').fill('5');
        await panel.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect(creatine.getByText('/ 5 g')).toBeVisible();
        expect(receipts()).toBe(3);

        await creatine.getByRole('button', { name: 'Opzioni' }).click();
        await first.getByRole('menuitem', { name: 'Duplica' }).click();
        await expect(panel.getByRole('article', { name: 'Creatina fixture - 1', exact: true })).toBeVisible();
        expect(receipts()).toBe(4);

        await creatine.getByRole('button', { name: '+ Aggiungi', exact: true }).click();
        const removeIntake = creatine.getByRole('button', { name: /Rimuovi assunzione di 3 g/ });
        await expect(removeIntake).toBeVisible();
        const readIntakes = () => second.evaluate(async date =>
            (await window.kindeReplicaFixture!.refresh()).data.nutrition?.[date]?.supplementsIntake ?? [], yesterday);
        expect(await readIntakes()).toMatchObject([{ amount: 3 }]);
        expect(receipts()).toBe(5);
        await removeIntake.click();
        await expect(creatine).toBeVisible();
        await expect(removeIntake).toHaveCount(0);
        expect(await readIntakes()).toEqual([]);
        expect(firstCommitStatuses).toEqual([429, 200, 200, 200, 200, 200]);
        expect(receipts()).toBe(6);
    }, { planningUi: true });
});

test('edits and removes a Kinde archive food without removing its logged meal', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        const name = 'Riso archivio';
        expect(await second.evaluate(name => window.kindeReplicaFixture!.submit({
            type: 'food.upsert', food: { id: 0, name, baseQty: 100, unit: 'g', kcal: 350, carbs: 75, pro: 7, fat: 1 },
        }), name)).toMatchObject({ kind: 'cloud-acknowledged' });
        await first.bringToFront();
        await mountKindePlanning(first);
        const diary = first.getByRole('region', { name: 'Diario pasti' });
        await expect(diary).toHaveCount(0);
        await openKindeAccountArchive(first, 'nutrition', 'Diario e alimenti');
        await diary.getByRole('tab', { name: 'Alimenti' }).click();
        const archive = diary.getByRole('tabpanel', { name: 'Alimenti' });
        const row = archive.getByRole('article', { name, exact: true });
        const menu = (action: string) => first.getByRole('menuitem', { name: action, exact: true });
        await archive.getByRole('textbox', { name: 'Cerca alimenti per nome o marca' }).fill(name);
        await row.getByRole('button', { name: 'Opzioni' }).click();
        await menu('Modifica').click();
        await archive.getByLabel('Kcal', { exact: true }).fill('360');
        await archive.getByRole('button', { name: 'Salva modifiche' }).click();
        const pending = first.getByText('Conferma cloud in attesa', { exact: false });
        await expect(pending).toBeVisible();
        await expect(diary).toHaveCount(0);
        expect(receipts()).toBe(1);
        expect(firstCommitStatuses).toEqual([429]);

        allowFirstCommit();
        await first.getByRole('button', { name: 'Verifica salvataggio' }).click();
        await expect(row.getByText('360 kcal')).toBeVisible();
        await expect(archive.getByRole('textbox', { name: 'Cerca alimenti per nome o marca' })).toHaveValue(name);
        const readData = () => second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data);
        expect((await readData()).customFoods).toMatchObject([{ id: '0', name, kcal: 360 }]);
        expect(receipts()).toBe(2);

        await row.getByRole('button', { name: 'Opzioni' }).click();
        await menu('Duplica').click();
        await expect(archive.getByRole('article', { name: name + ' - 1', exact: true })).toBeVisible();
        await row.getByRole('button', { name: 'Aggiungi ' + name + ' a Pranzo' }).click();
        await expect(archive).toBeVisible();
        expect(receipts()).toBe(4);

        await row.getByRole('button', { name: 'Opzioni' }).click();
        await menu('Elimina').click();
        const dialog = first.getByRole('alertdialog', { name: 'Conferma' });
        await expect(dialog).not.toContainText(name);
        await dialog.getByRole('button', { name: 'Annulla' }).click();
        await expect(row).toBeVisible();
        expect(receipts()).toBe(4);
        await row.getByRole('button', { name: 'Opzioni' }).click();
        await menu('Elimina').click();
        await dialog.getByRole('button', { name: 'Conferma' }).click();
        await expect(archive).toBeVisible();
        await expect(row).toHaveCount(0);
        const data = await readData();
        expect(data.customFoods).toMatchObject([{ name: name + ' - 1' }]);
        const meals = Object.values(data.nutrition ?? {}).flatMap(day => day.meals ?? []);
        expect(meals).toMatchObject([{ name, foodId: '0', kcal: 360, meal: 'Pranzo' }]);
        expect(receipts()).toBe(5);
        expect(firstCommitStatuses).toEqual([429, 200, 200, 200, 200]);
    }, { planningUi: true });
});

test('recovers a Kinde edit made offline after a competing browser save', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        allowFirstCommit();
        await first.context().setOffline(true);
        await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(false);
        await expect(first.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { height: '184' },
        }))).resolves.toEqual({ kind: 'local-pending', pendingCount: 1 });
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile?.height)).toBe('184');
        expect(firstCommitStatuses).toEqual([]);
        expect(receipts()).toBe(0);

        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { neck: '37' },
        }))).toEqual({ kind: 'cloud-acknowledged', operations: 1 });
        expect(await second.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile?.height)).toBeUndefined();
        expect(receipts()).toBe(1);

        await first.context().setOffline(false);
        await first.reload();
        expect(await first.evaluate(() => window.kindeReplicaFixture)).toBeUndefined();
        await loadKindeReplica(first);
        const merged = { height: '184', neck: '37' };
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile)).toMatchObject(merged);
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile)).toMatchObject(merged);
        expect(firstCommitStatuses).toEqual([200]);
        expect(receipts()).toBe(2);
    });
});

test('merges two offline Kinde tabs on one device before acknowledging their shared journal', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        allowFirstCommit();
        // A second tab in the SAME browser profile shares IndexedDB, vault
        // control, cookies and replica identity, unlike the remote device.
        const sibling = await first.context().newPage();
        await sibling.goto(first.url());
        await loadKindeReplica(sibling);

        await first.context().setOffline(true);
        await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(false);
        await expect.poll(() => sibling.evaluate(() => navigator.onLine)).toBe(false);
        const outcomes = await Promise.all([
            first.evaluate(() => window.kindeReplicaFixture!.submit({
                type: 'profile.patch', patch: { height: '184' },
            })),
            sibling.evaluate(() => window.kindeReplicaFixture!.submit({
                type: 'profile.patch', patch: { neck: '37' },
            })),
        ]);
        expect(outcomes.map(outcome => outcome.kind)).toEqual(['local-pending', 'local-pending']);
        expect(firstCommitStatuses).toEqual([]);
        expect(receipts()).toBe(0);

        await first.context().setOffline(false);
        await first.reload();
        await loadKindeReplica(first);
        const merged = { height: '184', neck: '37' };
        expect(await first.evaluate(() => window.kindeReplicaFixture!.snapshot()?.data.profile)).toMatchObject(merged);
        expect(await sibling.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile))
            .toMatchObject(merged);
        expect(await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.profile))
            .toMatchObject(merged);
        expect(firstCommitStatuses).toEqual([200]);
        expect(receipts()).toBe(1);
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

test('finds and duplicates a personal Kinde exercise without modifying routines or the source', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        const exercise = {
            id: 'ex-custom-candidate', name: 'Rematore personale', notes: 'Presa neutra',
            setsCount: 4, muscles: ['lats_left'], sets: [],
        };
        expect(await second.evaluate(exercise => window.kindeReplicaFixture!.submit([
            { type: 'exercise.upsert', exercise },
            { type: 'routine.upsert', routine: { id: 'exercise-test-routine', name: 'Trazione',
                exercises: [{ exId: exercise.id, setsCount: 4 }] } },
        ]), exercise)).toMatchObject({ kind: 'cloud-acknowledged' });
        const before = receipts();

        await first.bringToFront();
        await mountKindePlanning(first);
        const archive = first.getByRole('region', { name: 'Esercizi personali account' });
        await expect(archive).toHaveCount(0);
        await openKindeAccountArchive(first, 'training', 'Esercizi');
        const search = archive.getByRole('searchbox', { name: 'Cerca esercizio' });
        await search.fill('non presente');
        await expect(archive.getByText('Nessun esercizio trovato.')).toBeVisible();
        await search.fill('rematore neutra');
        await archive.getByRole('button', { name: 'Apri dettaglio di Rematore personale', exact: true }).click();
        const detail = archive.getByRole('region', { name: 'Dettaglio esercizio' });
        await expect(detail.getByText('Presa neutra')).toBeVisible();
        await expect(detail.getByText('1 scheda', { exact: true })).toBeVisible();
        await expect(detail.getByRole('button', { name: 'Modifica' })).toBeVisible();
        await expect(detail.getByRole('button', { name: 'Elimina' })).toBeVisible();
        expect(receipts()).toBe(before);

        await detail.getByRole('button', { name: 'Duplica' }).click();
        await expect.poll(() => firstCommitStatuses).toEqual([429]);
        await expect(archive).toHaveCount(0);
        expect(receipts()).toBe(before);
        allowFirstCommit();
        await first.getByRole('button', { name: 'Verifica salvataggio' }).click();
        await expect(archive.getByRole('button', { name: 'Apri dettaglio di Rematore personale - 1' })).toBeVisible();
        expect(firstCommitStatuses).toEqual([429, 200]);
        expect(receipts()).toBe(before + 1);

        const { data } = await second.evaluate(() => window.kindeReplicaFixture!.refresh());
        expect(data.library).toHaveLength(2);
        expect(data.library).toContainEqual(expect.objectContaining(exercise));
        const duplicate = data.library?.find(item => item.name === 'Rematore personale - 1');
        expect(duplicate).toMatchObject({ notes: exercise.notes, muscles: exercise.muscles, setsCount: 4 });
        expect(duplicate?.id).not.toBe(exercise.id);
        expect(data.routines?.find(routine => routine.id === 'exercise-test-routine')?.exercises)
            .toEqual([{ exId: exercise.id, setsCount: 4 }]);
    }, { planningUi: true });
});

test('recovers a Kinde exercise draft and replicates its creation, edit and confirmed deletion', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        const archive = first.getByRole('region', { name: 'Esercizi personali account' });
        const draft = archive.getByRole('region', { name: 'Bozza esercizio account' });
        const start = receipts();
        const sealedSlot = `logbook:v2:user:k_${'T'.repeat(43)}:sealed:draft_exercise`;
        const openArchive = () => openKindeAccountArchive(first, 'training', 'Esercizi');
        const openDraft = () => archive.getByRole('button', { name: 'Crea o riprendi esercizio' }).click();

        await first.bringToFront();
        await mountKindePlanning(first);
        await openArchive();
        await openDraft();
        await draft.getByRole('textbox', { name: 'Nome esercizio' }).fill('Panca dal dispositivo');
        await draft.getByRole('textbox', { name: 'Note di setup' }).fill('Presa stretta');
        await draft.getByRole('spinbutton', { name: 'Peso attrezzo, espresso in kg' }).fill('12.5');
        await draft.getByRole('searchbox', { name: 'Seleziona muscoli dall’elenco' }).fill('petto');
        await draft.getByRole('button', { name: 'Petto', exact: true }).click();
        expect(await first.evaluate(key => {
            const raw = localStorage.getItem(key);
            return raw?.startsWith('tlb-sealed:v1:') && !raw.includes('Panca dal dispositivo')
                && localStorage.getItem(key.replace(':sealed:', ':')) === null;
        }, sealedSlot)).toBe(true);
        expect(receipts()).toBe(start);

        await first.reload();
        await mountKindePlanning(first);
        await openArchive();
        await openDraft();
        await expect(draft.getByRole('textbox', { name: 'Nome esercizio' })).toHaveValue('Panca dal dispositivo');
        await expect(draft.getByRole('textbox', { name: 'Note di setup' })).toHaveValue('Presa stretta');
        await expect(draft.getByRole('spinbutton', { name: 'Peso attrezzo, espresso in kg' })).toHaveValue('12.5');
        await expect(draft.getByRole('button', { name: 'Rimuovi Petto dai muscoli primari' })).toBeVisible();
        await draft.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(() => firstCommitStatuses).toEqual([429]);
        await expect(first.getByRole('button', { name: 'Verifica salvataggio' })).toBeVisible();
        expect(await first.evaluate(key => localStorage.getItem(key), sealedSlot)).toBeNull();
        expect(receipts()).toBe(start);

        allowFirstCommit();
        await first.getByRole('button', { name: 'Verifica salvataggio' }).click();
        await archive.getByRole('button', { name: 'Apri dettaglio di Panca dal dispositivo' }).click();
        await archive.getByRole('button', { name: 'Modifica', exact: true }).click();
        await draft.getByRole('textbox', { name: 'Nome esercizio' }).fill('Panca modificata');
        await draft.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect(archive.getByRole('button', { name: 'Apri dettaglio di Panca modificata' })).toBeVisible();
        expect(receipts()).toBe(start + 2);
        const updated = await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.library?.[0]);
        expect(updated).toMatchObject({ name: 'Panca modificata', notes: 'Presa stretta', equipmentWeight: 12.5, muscles: ['chest'] });

        expect(await second.evaluate(id => window.kindeReplicaFixture!.submit({
            type: 'routine.create', routine: { id: 'exercise-linked-routine', name: 'Scheda collegata', exercises: [{ exId: id, setsCount: 4 }] },
        }), updated!.id)).toMatchObject({ kind: 'cloud-acknowledged' });
        await closeKindeAccountArchive(first);
        await openArchive();
        await archive.getByRole('button', { name: 'Apri dettaglio di Panca modificata' }).click();
        const detail = archive.getByRole('region', { name: 'Dettaglio esercizio' });
        await expect(detail.getByText('1 scheda', { exact: true })).toBeVisible();
        const confirm = async () => {
            await detail.getByRole('button', { name: 'Elimina' }).click();
            const dialog = first.getByRole('alertdialog', { name: 'Conferma' });
            await expect(dialog).toContainText('dalla scheda che lo usa');
            return dialog;
        };
        await (await confirm()).getByRole('button', { name: 'Annulla' }).click();
        expect(receipts()).toBe(start + 3);
        await (await confirm()).getByRole('button', { name: 'Conferma' }).click();
        await expect(archive.getByText('Nessun esercizio disponibile.')).toBeVisible();
        expect(firstCommitStatuses).toEqual([429, 200, 200, 200]);
        expect(receipts()).toBe(start + 4);
        const result = await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data);
        expect(result.library ?? []).toEqual([]);
        expect(result.routines).toEqual([{ id: 'exercise-linked-routine', name: 'Scheda collegata', exercises: [] }]);
    }, { planningUi: true });
});
