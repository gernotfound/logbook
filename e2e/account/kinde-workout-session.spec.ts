import { expect, test } from '../fixtures';
import { mountKindePlanning, openKindeAccountArchive, withKindeReplicaDevices } from './kindeReplicaFixture';
import { expectScreenLocks, observeScreenLock } from '../screen-lock';

test('starts a Kinde cycle routine, restores the timer and device edits, and saves once at the end', async ({ browser }) => {
    // Two reloads each re-establish the encrypted archive before the next commit.
    test.setTimeout(60_000);
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, allowFirstCommit }) => {
        const seed = await second.evaluate(() => window.kindeReplicaFixture!.submit([
            { type: 'exercise.upsert', exercise: { id: 'test-bench', name: 'Panca sintetica', setsCount: 1, sets: [] } },
            { type: 'routine.create', routine: { id: 'test-routine', name: 'Scheda sintetica',
                exercises: [{ exId: 'test-bench', setsCount: 1 }] } },
            { type: 'routine.create', routine: { id: 'test-routine-next', name: 'Scheda successiva', exercises: [] } },
            { type: 'training-cycle.upsert', cycle: { id: 'test-cycle', name: 'Ciclo sintetico', durationWeeks: 4,
                sessionsPerWeek: 2, routines: [
                    { routineId: 'test-routine', frequencyPerWeek: 1 },
                    { routineId: 'test-routine-next', frequencyPerWeek: 1 },
                ] } },
            { type: 'active-cycle.switch', id: 'test-cycle', expectedActiveId: null },
        ]));
        expect(seed.kind).toBe('cloud-acknowledged');
        const before = receipts();
        allowFirstCommit();
        await first.bringToFront();
        const workout = first.getByRole('region', { name: 'Allenamento account', exact: true });
        const open = async () => {
            await mountKindePlanning(first);
            await openKindeAccountArchive(first);
            await expect(workout).toBeVisible();
        };
        await open();
        await expect(workout.getByRole('button', { name: 'Riprendi allenamento' })).toHaveCount(0);
        await expect(workout.getByRole('button', { name: /Avvia Scheda sintetica/ })).toBeVisible();
        await workout.getByRole('button', { name: /Avvia Scheda sintetica/ }).click();
        await expect(workout.getByRole('heading', { name: 'Come arrivi oggi?' })).toBeVisible();
        await first.reload();
        await open();
        await expect(workout.getByRole('button', { name: 'Riprendi allenamento' })).toHaveCount(0);
        await expect(workout.getByRole('heading', { name: 'Come arrivi oggi?' })).toBeVisible();
        await workout.getByRole('button', { name: 'Energia: 4 su 5' }).click();
        await workout.getByRole('button', { name: 'Inizia allenamento' }).click();

        const finish = workout.getByRole('button', { name: 'Termina allenamento' });
        await expect(finish).toBeVisible();
        await expect(workout.getByText('Durata allenamento', { exact: true })).toBeVisible();
        await workout.getByRole('button', { name: 'Avvia recupero', exact: true }).click();
        await expect(workout.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();
        const exercise = workout.getByRole('button', { name: /Panca sintetica/ });
        await exercise.click();
        await workout.getByPlaceholder('Kg', { exact: true }).fill('55.5');
        await workout.getByPlaceholder('Reps', { exact: true }).fill('8');
        await expect(workout.getByPlaceholder('Kg', { exact: true })).toHaveValue('55.5');
        // Shared navigation preserves the active workout and unsent device draft.
        await first.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('button', { name: 'Nutrizione', exact: true }).click();
        await expect(workout).toBeHidden();
        await first.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('button', { name: 'Allenamento', exact: true }).click();
        await expect(workout.getByPlaceholder('Kg', { exact: true })).toHaveValue('55.5');
        await expect(workout.getByPlaceholder('Reps', { exact: true })).toHaveValue('8');
        await first.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('button', { name: 'Home', exact: true }).click();
        await first.getByRole('button', { name: 'Riprendi allenamento', exact: true }).click();
        await expect(first.getByRole('tab', { name: 'Sessione', selected: true })).toBeVisible();
        await expect(workout.getByRole('button', { name: 'Termina allenamento' })).toBeVisible();
        await expect(workout.getByPlaceholder('Kg', { exact: true })).toHaveValue('55.5');
        expect(receipts()).toBe(before);
        expect(await first.evaluate(() => Object.keys(localStorage).some(key =>
            key.includes('draft:buffered:') || key === 'logbook:v2:guest:sealed:timer'))).toBe(false);

        await first.reload();
        await open();
        await expect(workout.getByRole('button', { name: 'Riprendi allenamento' })).toHaveCount(0);
        await expect(workout.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();
        await workout.getByRole('button', { name: 'Pausa recupero' }).click();
        await workout.getByRole('button', { name: 'Opzioni timer' }).click();
        await workout.getByRole('menuitem', { name: 'Metronomo', exact: true }).click();
        await expect(workout.getByRole('region', { name: 'Metronomo', exact: true })).toBeVisible();
        await exercise.click();
        await expect(workout.getByPlaceholder('Kg', { exact: true })).toHaveValue('55.5');
        await expect(workout.getByPlaceholder('Reps', { exact: true })).toHaveValue('8');
        await finish.click();
        await workout.getByRole('button', { name: 'Umore: 4 su 5' }).click();
        await workout.getByLabel('Acqua bevuta (litri)').fill('1.5');
        await first.reload();
        await open();
        await expect(workout.getByRole('button', { name: 'Riprendi allenamento' })).toHaveCount(0);
        await expect(workout.getByLabel('Acqua bevuta (litri)')).toHaveValue('1.5');
        expect(receipts()).toBe(before);
        await workout.getByRole('button', { name: 'Salva e termina' }).click();
        await expect.poll(receipts).toBe(before + 1);
        const report = workout.getByRole('dialog');
        await expect(report.getByRole('heading', { name: 'Scheda sintetica', exact: true })).toBeVisible();
        await expect(report.getByRole('button', { name: 'Salva come scheda' })).toHaveCount(0);
        await report.getByRole('button', { name: 'Chiudi e torna alla Home' }).click();
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
        await openKindeAccountArchive(first, 'training', 'Sessione');
        await expect(workout.getByRole('button', { name: 'Allenamento libero' })).toBeVisible();
        await expect(workout.getByRole('button', { name: /Avvia Scheda successiva/ })).toBeVisible();
        const saved = await second.evaluate(async () => {
            const data = (await window.kindeReplicaFixture!.refresh()).data;
            return { active: data.activeWorkout, history: data.history };
        });
        expect(saved.active).toBeNull();
        expect(saved.history).toMatchObject([{
            routineId: 'test-routine', cycleId: 'test-cycle', readiness: { energy: 4 }, moodRating: 4, waterLiters: 1.5,
            exercises: [{ exId: 'test-bench', sets: [{ kg: '55.5', reps: '8' }] }],
        }]);
    }, { planningUi: true });
});


test('saves a completed free Kinde workout as a personal routine from the final report', async ({ browser }) => {
    test.setTimeout(60_000);
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, allowFirstCommit }) => {
        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'exercise.upsert',
            exercise: { id: 'report-bench', name: 'Panca report sintetica', setsCount: 1, sets: [] },
        }))).toMatchObject({ kind: 'cloud-acknowledged' });
        const before = receipts();
        allowFirstCommit();
        await first.bringToFront();
        await mountKindePlanning(first);
        await openKindeAccountArchive(first, 'training', 'Sessione');
        const workout = first.getByRole('region', { name: 'Allenamento account', exact: true });
        await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
        await workout.getByRole('button', { name: 'Energia: 4 su 5' }).click();
        await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
        await workout.getByPlaceholder('Cerca esercizio per nome...').fill('Panca report sintetica');
        await workout.getByRole('option', { name: /Panca report sintetica/ }).click();
        await workout.getByRole('button', { name: /Panca report sintetica/ }).click();
        await workout.getByPlaceholder('Kg', { exact: true }).fill('40');
        await workout.getByPlaceholder('Reps', { exact: true }).fill('8');
        await workout.getByRole('button', { name: 'Termina allenamento', exact: true }).click();
        await expect(workout.getByRole('dialog')).toHaveCount(0);
        await workout.getByRole('button', { name: 'Salva e termina', exact: true }).click();
        await expect.poll(receipts).toBe(before + 1);
        const report = workout.getByRole('dialog');
        await expect(report.getByText('Allenamento completato', { exact: true })).toBeVisible();
        await report.getByRole('button', { name: 'Salva come scheda', exact: true }).click();
        await report.getByRole('textbox', { name: 'Nome nuova scheda' }).fill('Scheda dal report');
        await report.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(receipts).toBe(before + 2);
        await expect(report.getByRole('button', { name: 'Salva come scheda', exact: true })).toBeVisible();
        const data = await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data);
        expect(data.activeWorkout).toBeNull();
        expect(data.history).toMatchObject([{ exercises: [{ exId: 'report-bench', sets: [{ kg: '40', reps: '8' }] }] }]);
        expect(data.routines).toMatchObject([{ name: 'Scheda dal report', exercises: [
            { exId: 'report-bench', setsCount: 1, minReps: 8, maxReps: 8 },
        ] }]);
        expect(receipts()).toBe(before + 2);
        await report.getByRole('button', { name: 'Chiudi e torna alla Home' }).click();
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
    }, { planningUi: true });
});

test('creates an exercise during a Kinde workout: session and screen stay on until its end', async ({ browser }) => {
    test.setTimeout(60_000);
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, allowFirstCommit }) => {
        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit({
            type: 'exercise.upsert', exercise: { id: 'running-bench', name: 'Panca in corso', setsCount: 1, sets: [] },
        }))).toMatchObject({ kind: 'cloud-acknowledged' });
        const before = receipts();
        allowFirstCommit();
        await first.bringToFront();
        await observeScreenLock(first);
        await first.reload();
        await mountKindePlanning(first);
        await openKindeAccountArchive(first, 'training', 'Sessione');
        const workout = first.getByRole('region', { name: 'Allenamento account', exact: true });
        await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
        await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
        await expectScreenLocks(first, 1);
        const search = workout.getByPlaceholder('Cerca esercizio per nome...');
        await search.fill('Panca in corso');
        await workout.getByRole('option', { name: /Panca in corso/ }).click();
        await workout.getByRole('button', { name: /Panca in corso/ }).click();
        await workout.getByPlaceholder('Kg', { exact: true }).fill('55');
        await workout.getByRole('button', { name: 'Avvia recupero', exact: true }).click();

        await first.getByRole('tab', { name: 'Esercizi', exact: true }).click();
        const library = first.getByRole('region', { name: 'Esercizi personali account' });
        await library.getByRole('button', { name: 'Crea esercizio', exact: true }).click();
        await library.getByLabel(/Nome/).first().fill('Rematore nuovo');
        await library.getByRole('button', { name: /Salva|Crea/ }).last().click();
        await expect.poll(receipts).toBe(before + 1);
        await first.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('button', { name: 'Nutrizione', exact: true }).click();
        await expect(workout).toBeHidden();
        await expectScreenLocks(first, 1);

        await first.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('button', { name: 'Allenamento', exact: true }).click();
        await first.getByRole('tab', { name: 'Sessione', exact: true }).click();
        await expect(workout.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();
        await expect(workout.getByPlaceholder('Kg', { exact: true })).toHaveValue('55');
        await search.fill('Rematore nuovo');
        await workout.getByRole('option', { name: /Rematore nuovo/ }).click();
        await expect(workout.getByRole('button', { name: /^Rematore nuovo/ })).toBeVisible();
        await workout.getByRole('button', { name: 'Termina allenamento', exact: true }).click();
        await workout.getByRole('button', { name: 'Salva e termina', exact: true }).click();
        await expect.poll(receipts).toBe(before + 2);
        await expectScreenLocks(first, 0);
    }, { planningUi: true });
});
