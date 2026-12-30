import { readFile } from 'node:fs/promises';
import { expect, test } from '../fixtures';
import { buildClient, mountKindePlanning, openKindeAccountArchive, withKindeReplicaDevices } from './kindeReplicaFixture';

test('recovers changes to Kinde history without replacing the current workout', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, allowFirstCommit }) => {
        expect(await second.evaluate(() => window.kindeReplicaFixture!.submit([
            { type: 'history.upsert', workout: { id: 'edit-history', date: '2026-11-20', routineName: 'Seduta storica',
                globalDurationStr: '00:30:00', exercises: [] } },
            { type: 'active-workout.set', workout: { id: 'kept-active', date: '2026-11-21',
                routineName: 'Seduta corrente', exercises: [] } },
        ]))).toMatchObject({ kind: 'cloud-acknowledged' });
        const before = receipts();
        allowFirstCommit();
        await first.bringToFront();
        const card = first.getByRole('article').filter({
            has: first.getByRole('button', { name: 'Apri il dettaglio di Seduta storica' }),
        });
        const open = async () => {
            await mountKindePlanning(first);
            await openKindeAccountArchive(first, 'training', 'Storico');
            await expect(card).toBeVisible();
        };
        await open();
        await card.getByRole('button', { name: 'Opzioni' }).click();
        await card.getByRole('menuitem', { name: 'Modifica allenamento' }).click();
        const editor = first.getByRole('region', { name: 'Editor dello storico allenamenti' });
        const duration = editor.getByLabel('Durata della sessione');
        await duration.fill('45:90');
        // The first return to the app after the archive was created must not close the editor.
        const verified = first.waitForResponse(response => new URL(response.url()).pathname === '/v1/sync/online/status');
        await first.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
        await verified;
        await expect(duration).toHaveValue('45:90');
        await editor.getByRole('button', { name: 'Salva modifiche' }).click();
        await expect(editor.getByRole('alert')).toContainText('Usa una durata valida');
        expect(receipts()).toBe(before);

        await editor.getByLabel('Acqua bevuta (litri)').fill('1.25');
        await editor.getByRole('button', { name: 'Umore: 4 su 5' }).click();
        await duration.fill('00:45:00');
        await first.reload();
        await open();
        await first.getByRole('button', { name: 'Riprendi', exact: true }).click();
        await expect(duration).toHaveValue('00:45:00');
        await expect(editor.getByLabel('Acqua bevuta (litri)')).toHaveValue('1.25');
        await editor.getByRole('button', { name: 'Salva modifiche' }).click();
        await expect.poll(receipts).toBe(before + 1);
        await expect(card).toBeVisible();
        const data = await second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data);
        expect(data.activeWorkout).toMatchObject({ id: 'kept-active', routineName: 'Seduta corrente' });
        expect(data.history).toMatchObject([{ id: 'edit-history', globalDurationStr: '00:45:00', moodRating: 4, waterLiters: 1.25 }]);
    }, { planningUi: true });
});

test('reviews four sessions of the same routine from the account workout report', async ({ browser }, testInfo) => {
    test.setTimeout(60_000);
    await withKindeReplicaDevices(browser, async ({ first, second, receipts, allowFirstCommit }) => {
        await first.setViewportSize({ width: 390, height: 844 });
        // The small planning fixture omits the PWA shell's appearance and global styles.
        const [appearance, { css }] = await Promise.all([
            readFile(new URL('../../public/appearance.css', import.meta.url), 'utf8'),
            buildClient('account-app'),
        ]);
        await first.addStyleTag({ content: appearance + '\n' + css });
        await first.evaluate(() => {
            const viewport = document.createElement('meta');
            viewport.name = 'viewport';
            viewport.content = 'width=device-width, initial-scale=1';
            document.head.append(viewport);
        });
        await first.emulateMedia({ reducedMotion: 'reduce' });
        const result = await second.evaluate(() => {
            const names = ['Goblet squat', 'Chest press', 'Lat machine', 'Leg curl', 'Rematore al cavo', 'Shoulder press'];
            const weights = [[16, 30, 35, 20, 25, 15], [18, 30, 37.5, 20, 27.5, 15],
                [18, 32.5, 37.5, 22.5, 27.5, 17.5], [20, 32.5, 40, 22.5, 30, 17.5]];
            return window.kindeReplicaFixture!.submit([
                ...names.map((name, index) => ({
                    type: 'exercise.upsert' as const, exercise: { id: `report-${index}`, name, setsCount: 3, sets: [] },
                })),
                { type: 'routine.create', routine: { id: 'report-full-body', name: 'Full body',
                    exercises: names.map((_, index) => ({ exId: `report-${index}`, setsCount: 3 })) } },
                ...weights.map((loads, i) => ({
                    type: 'history.upsert' as const, workout: {
                        id: `report-session-${i}`, date: `2026-12-${String(8 + 7 * i).padStart(2, '0')}`,
                        routineId: 'report-full-body', routineName: 'Full body', globalDurationStr: '00:52:00',
                        exercises: loads.map((kg, j) => ({ id: `report-exercise-${i}-${j}`, exId: `report-${j}`, sessionNote: '',
                            sets: [1, 2, 3].map(set => ({ id: `report-${i}-${j}-${set}`, kg: String(kg), reps: '10' })) })),
                    },
                })),
            ]);
        });
        expect(result.kind).toBe('cloud-acknowledged');
        const before = receipts();
        allowFirstCommit();
        await first.bringToFront();
        await mountKindePlanning(first);
        await openKindeAccountArchive(first, 'training', 'Storico');
        await first.getByRole('button', { name: 'Apri il dettaglio di Full body' }).click();
        const dialog = first.getByRole('dialog');
        await expect(dialog.getByText('+4,5%')).toBeVisible();
        await expect(dialog.getByText('4.665 → 4.875 kg')).toBeVisible();
        const graph = dialog.getByRole('group', { name: 'Sedute della scheda' });
        const current = graph.getByRole('button', { name: /29\/12\/2026/ });
        await expect(current).toHaveAttribute('aria-pressed', 'true');
        expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        const bounds = await dialog.evaluate(element => ({
            chartBottom: element.querySelector('.workout-volume-chart svg')!.getBoundingClientRect().bottom,
            datesTop: element.querySelector('.workout-volume-dates')!.getBoundingClientRect().top,
            exerciseListHeight: element.querySelector('.workout-report-exercise-list')!.getBoundingClientRect().height,
        }));
        expect(bounds.chartBottom).toBeLessThanOrEqual(bounds.datesTop);
        expect(bounds.exerciseListHeight).toBeGreaterThanOrEqual(6 * 44);
        const firstSession = graph.getByRole('button', { name: /08\/12\/2026/ });
        await firstSession.click();
        await expect(dialog.getByText('Prima seduta della scheda')).toBeVisible();
        await current.click();
        const exercise = dialog.locator('details').filter({ has: dialog.locator('summary').filter({ hasText: 'Goblet squat' }) });
        await exercise.locator('summary').click();
        const series = exercise.getByRole('table', { name: 'Serie registrate' });
        await expect(series.getByRole('cell', { name: '20 kg × 10' })).toHaveCount(3);
        await exercise.locator('summary').click();
        if (process.env.LOGBOOK_E2E_CAPTURE_SURFACES === '1') {
            await dialog.evaluate(element => { element.scrollTop = 0; });
            await testInfo.attach('workout-report-mobile', { body: await dialog.screenshot(), contentType: 'image/png' });
            await first.setViewportSize({ width: 1280, height: 900 });
            await testInfo.attach('workout-report-desktop', { body: await dialog.screenshot(), contentType: 'image/png' });
        }
        await first.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        expect(receipts()).toBe(before);
    }, { planningUi: true });
});
