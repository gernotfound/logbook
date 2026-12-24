import { expect, test } from '../fixtures';
import { mountKindePlanning, closeKindeAccountArchive, openKindeAccountArchive, withKindeReplicaDevices } from './kindeReplicaFixture';
import type { DomainOperation } from '../../src/lib/sync/domainOperations';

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
        await expect(detail.getByRole('button', { name: 'Modifica' })).toBeVisible();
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

test('edits a Kinde measurement from history without replacing a draft for another date', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        const dates = ['2026-10-17', '2026-10-18'];
        expect(await second.evaluate(dates => window.kindeReplicaFixture!.submit([
            { type: 'nutrition-day.patch', date: dates[0], patch: { weight: 77.5, measurementTime: '07:50' } },
            { type: 'nutrition-day.patch', date: dates[1], patch: { weight: 78, measurementTime: '08:00' } },
        ]), dates)).toMatchObject({ kind: 'cloud-acknowledged' });
        const before = receipts();
        await first.bringToFront();
        await mountKindePlanning(first);
        await openKindeAccountArchive(first, 'data', 'Storico');
        const history = first.getByRole('region', { name: 'Storico rilevazioni account' });
        const measurements = first.getByRole('region', { name: 'Misurazioni corporee account' });
        const tabs = first.getByRole('tablist', { name: 'Sotto-menu Dati account' });
        await history.getByRole('button', { name: 'Apri dettaglio del 18/10/2026' }).click();
        await history.getByRole('dialog', { name: 'Dettaglio dati' }).getByRole('button', { name: 'Modifica', exact: true }).click();
        await expect(tabs.getByRole('tab', { name: 'Misurazioni' })).toHaveAttribute('aria-selected', 'true');
        await expect(measurements.getByText(/^Bozza del 2026-10-18\./)).toBeVisible();
        const weight = measurements.getByLabel(/^Peso/);
        await expect(weight).toHaveValue('78');
        await weight.fill('79');
        await tabs.getByRole('tab', { name: 'Sonno' }).click();
        await expect(first.getByRole('region', { name: 'Sonno account' }).getByLabel('Data della notte')).toHaveValue(dates[1]);
        expect(receipts()).toBe(before);

        await tabs.getByRole('tab', { name: 'Storico' }).click();
        await history.getByRole('button', { name: /17 ottobre 2026, 1 rilevazione/i }).click();
        await history.getByRole('button', { name: 'Opzioni' }).click();
        await history.getByRole('menuitem', { name: 'Modifica misurazione' }).click();
        await expect(measurements.getByText(/È aperta la bozza del 2026-10-18, non del 2026-10-17/)).toBeVisible();
        await expect(weight).toHaveValue('79');
        await tabs.getByRole('tab', { name: 'Sonno' }).click();
        await expect(first.getByRole('region', { name: 'Sonno account' }).getByLabel('Data della notte')).toHaveValue(dates[0]);
        await tabs.getByRole('tab', { name: 'Misurazioni' }).click();

        await measurements.getByRole('button', { name: 'Chiudi e conserva bozza' }).click();
        await expect(measurements.getByLabel('Data della misurazione')).toHaveValue(dates[0]);
        await measurements.getByRole('button', { name: 'Modifica o riprendi misurazione' }).click();
        await expect(measurements.getByText(/^Bozza del 2026-10-18\./)).toBeVisible();
        await expect(weight).toHaveValue('79');
        expect(receipts()).toBe(before);
        expect(firstCommitStatuses).toEqual([]);

        allowFirstCommit();
        await measurements.getByRole('button', { name: 'Salva modifiche' }).click();
        await expect.poll(receipts).toBe(before + 1);
        expect(firstCommitStatuses).toEqual([200]);
        const data = await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.nutrition);
        expect(data?.[dates[0]]?.weight).toBe(77.5);
        expect(data?.[dates[1]]?.weight).toBe(79);

        await tabs.getByRole('tab', { name: 'Storico' }).click();
        await history.getByRole('button', { name: 'Apri dettaglio del 18/10/2026' }).click();
        await first.getByRole('dialog', { name: 'Dettaglio dati' }).getByRole('button', { name: 'Modifica', exact: true }).click();
        await expect(weight).toHaveValue('79');
        await weight.fill('80');
        await measurements.getByRole('button', { name: 'Annulla', exact: true }).click();
        await first.getByRole('alertdialog', { name: 'Conferma' }).getByRole('button', { name: 'Conferma' }).click();
        await expect(tabs.getByRole('tab', { name: 'Storico' })).toHaveAttribute('aria-selected', 'true');
        expect(receipts()).toBe(before + 1);
        await history.getByRole('button', { name: 'Apri dettaglio del 18/10/2026' }).click();
        await first.getByRole('dialog', { name: 'Dettaglio dati' }).getByRole('button', { name: 'Modifica', exact: true }).click();
        await expect(weight).toHaveValue('79');
        await weight.fill('80');
        await measurements.getByRole('button', { name: 'Salva modifiche' }).click();
        await expect(tabs.getByRole('tab', { name: 'Storico' })).toHaveAttribute('aria-selected', 'true');
        await expect.poll(receipts).toBe(before + 2);
        const updated = await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data.nutrition);
        expect(updated?.[dates[0]]?.weight).toBe(77.5);
        expect(updated?.[dates[1]]?.weight).toBe(80);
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
            await library.getByRole('button', { name: 'Crea scheda' }).click();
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
        // An unverified save keeps its sealed draft; reopening the editor after
        // the online check releases it.
        expect(await first.evaluate(key => localStorage.getItem(key), draftSlot)).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
        expect(receipts()).toBe(before);
        allowFirstCommit();
        await first.getByRole('button', { name: 'Verifica salvataggio' }).click();
        await expect(library.getByText(title, { exact: true })).toBeVisible();

        await library.getByRole('button', { name: 'Opzioni' }).click();
        await library.getByRole('menuitem', { name: 'Modifica' }).click();
        await editor.getByRole('textbox', { name: 'Nome scheda' }).fill('Scheda aggiornata');
        await editor.getByRole('button', { name: 'Chiudi' }).click();
        await library.getByRole('button', { name: 'Crea scheda' }).click();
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

test('reopens a biometric draft over newer online data and keeps its save pending until verified', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, firstCommitStatuses, allowFirstCommit }) => {
        await first.bringToFront();
        await mountKindePlanning(first);
        const height = first.getByLabel(/^Altezza/);
        const pending = first.getByText('Salvataggio online non confermato');
        const shareImport = first.getByRole('heading', { name: 'Importa esercizi e schede' });
        await expect(height).toHaveCount(0);
        await expect(shareImport).toHaveCount(0);
        await first.getByRole('button', { name: 'Apri impostazioni' }).click();
        await first.getByRole('button', { name: /Dati e backup/ }).click();
        await expect(shareImport).toBeVisible();
        await first.getByRole('button', { name: 'Torna alle impostazioni' }).click();
        await first.getByRole('button', { name: 'Torna alla gestione account' }).click();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await height.fill('184');
        await expect(shareImport).toHaveCount(0);
        // The other device changes a different biometric field after the first
        // device captured its snapshot. Saving height must preserve that edit.
        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'profile.patch', patch: { gender: 'F' },
        }))).toMatchObject({ kind: 'cloud-acknowledged' });
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect(first.getByRole('alert')).toContainText('Impossibile verificare l’archivio');
        expect(firstCommitStatuses).toEqual([]);
        await first.getByRole('button', { name: 'Riapri il diario' }).click();
        await expect(height).toHaveValue('184');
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
        await expect(shareImport).toHaveCount(0);
        await first.getByRole('button', { name: 'Apri impostazioni' }).click();
        await first.getByRole('button', { name: /Dati e backup/ }).click();
        await expect(shareImport).toBeVisible();
    }, { planningUi: true });
});
