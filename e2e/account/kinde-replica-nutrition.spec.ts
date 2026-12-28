import { expect, test } from '../fixtures';
import { mountKindePlanning, closeKindeAccountArchive, openKindeAccountArchive, withKindeReplicaDevices } from './kindeReplicaFixture';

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
        const shareImport = first.getByRole('heading', { name: 'Importa esercizi e schede' });
        await expect(save).toHaveCount(0);
        await expect(shareImport).toHaveCount(0);
        await first.getByRole('button', { name: 'Apri impostazioni' }).click();
        await first.getByRole('button', { name: /Dati e backup/ }).click();
        await expect(shareImport).toBeVisible();
        await first.getByRole('button', { name: 'Torna alle impostazioni' }).click();
        await first.getByRole('button', { name: 'Torna all’account' }).click();
        await openKindeAccountArchive(first, 'nutrition', 'Pianificazione');
        await first.getByLabel(/Giorni ON/).fill('3');
        await expect(shareImport).toHaveCount(0);
        await first.getByRole('textbox', { name: /Note/ }).fill('Pianificazione sintetica');
        await save.click();
        const pending = first.getByText(/^Salvataggio non riuscito/);
        await expect(pending).toBeVisible();
        await expect(save).toHaveCount(0);
        expect(firstCommitStatuses).toEqual([429]);
        expect(receipts()).toBe(1);

        allowFirstCommit();
        await first.getByRole('button', { name: 'Riprova' }).click();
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
        await expect(shareImport).toHaveCount(0);
        await first.getByRole('button', { name: 'Apri impostazioni' }).click();
        await first.getByRole('button', { name: /Dati e backup/ }).click();
        await expect(shareImport).toBeVisible();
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
        const diary = first.getByRole('group', { name: 'Sezione nutrizione account' });
        await expect(diary).toHaveCount(0);
        await openKindeAccountArchive(first, 'nutrition', 'Pasti');
        await diary.getByRole('button', { name: /Giorno precedente/ }).click();
        await diary.getByRole('searchbox', { name: 'Cerca alimento' }).fill(foodName);
        await diary.getByRole('button', { name: `Aggiungi ${foodName} a Pranzo` }).click();

        const pending = first.getByText(/^Salvataggio non riuscito/);
        await expect(pending).toBeVisible();
        await expect(diary).toHaveCount(0);
        expect(firstCommitStatuses).toEqual([429]);
        expect(receipts()).toBe(1);

        allowFirstCommit();
        await first.getByRole('button', { name: 'Riprova' }).click();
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
        const question = first.getByRole('alertdialog', { name: 'Conferma' });
        await question.getByRole('button', { name: 'Annulla' }).click();
        await expect(edit).toContainText('60g');
        expect(receipts()).toBe(3);
        await diary.getByRole('button', { name: `Rimuovi ${foodName}` }).click();
        await question.getByRole('button', { name: 'Conferma' }).click();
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
        const diary = first.getByRole('group', { name: 'Sezione nutrizione account' });
        await expect(diary).toHaveCount(0);
        await openKindeAccountArchive(first, 'nutrition', 'Pasti');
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
        const diary = first.getByRole('group', { name: 'Sezione nutrizione account' });
        await expect(diary).toHaveCount(0);
        await openKindeAccountArchive(first, 'nutrition', 'Pasti');
        await diary.getByRole('tab', { name: 'Integratori' }).click();
        const panel = diary.getByRole('tabpanel', { name: 'Integratori' });
        await panel.getByRole('button', { name: /Giorno precedente/ }).click();
        const magnesiumInput = panel.getByRole('spinbutton', { name: 'Quantità assunzione Magnesio fixture' });
        await magnesiumInput.fill('200');
        await panel.getByRole('button', { name: /Nuovo integratore/ }).click();
        await panel.getByLabel('Nome integratore').fill('Creatina fixture');
        await panel.getByLabel('Dose singola (opzionale)').fill('3');
        await panel.getByRole('button', { name: 'Salva', exact: true }).click();
        const pending = first.getByText(/^Salvataggio non riuscito/);
        await expect(pending).toBeVisible();
        await expect(diary).toHaveCount(0);
        expect(firstCommitStatuses).toEqual([429]);
        expect(receipts()).toBe(1);

        allowFirstCommit();
        await first.getByRole('button', { name: 'Riprova' }).click();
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

        await creatine.getByRole('button', { name: 'Aggiungi', exact: true }).click();
        const removeIntake = creatine.getByRole('button', { name: /Rimuovi assunzione di 3 g/ });
        await expect(removeIntake).toBeVisible();
        const readIntakes = () => second.evaluate(async date =>
            (await window.kindeReplicaFixture!.refresh()).data.nutrition?.[date]?.supplementsIntake ?? [], yesterday);
        expect(await readIntakes()).toMatchObject([{ amount: 3 }]);
        expect(receipts()).toBe(5);
        await removeIntake.click();
        await first.getByRole('alertdialog', { name: 'Conferma' }).getByRole('button', { name: 'Conferma' }).click();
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
        const diary = first.getByRole('group', { name: 'Sezione nutrizione account' });
        await expect(diary).toHaveCount(0);
        await openKindeAccountArchive(first, 'nutrition', 'Pasti');
        await diary.getByRole('tab', { name: 'Alimenti' }).click();
        const archive = diary.getByRole('tabpanel', { name: 'Alimenti' });
        const row = archive.getByRole('article', { name, exact: true });
        const menu = (action: string) => first.getByRole('menuitem', { name: action, exact: true });
        await archive.getByRole('textbox', { name: 'Cerca alimenti per nome o marca' }).fill(name);
        const mealsPanel = diary.getByRole('tabpanel', { name: 'Pasti' });
        const openEdit = async () => {
            await row.getByRole('button', { name: 'Opzioni' }).click();
            await menu('Modifica').click();
            await expect(diary.getByRole('tab', { name: 'Pasti' })).toHaveAttribute('aria-selected', 'true');
            await expect(mealsPanel.getByRole('heading', { name: 'Modifica alimento' })).toBeVisible();
        };
        await openEdit();
        await mealsPanel.getByLabel('Kcal', { exact: true }).fill('361');
        await mealsPanel.getByRole('button', { name: 'Annulla', exact: true }).click();
        await first.getByRole('alertdialog', { name: 'Uscire senza salvare' }).getByRole('button', { name: 'Esci' }).click();
        await expect(diary.getByRole('tab', { name: 'Alimenti' })).toHaveAttribute('aria-selected', 'true');
        await expect(row.getByText('350 kcal')).toBeVisible();
        expect(receipts()).toBe(1);

        await openEdit();
        await mealsPanel.getByLabel('Kcal', { exact: true }).fill('360');
        await mealsPanel.getByRole('button', { name: 'Salva modifiche' }).click();
        const pending = first.getByText(/^Salvataggio non riuscito/);
        await expect(pending).toBeVisible();
        await expect(diary).toHaveCount(0);
        expect(receipts()).toBe(1);
        expect(firstCommitStatuses).toEqual([429]);

        allowFirstCommit();
        await first.getByRole('button', { name: 'Riprova' }).click();
        await expect(pending).toHaveCount(0);
        await diary.getByRole('tab', { name: 'Alimenti' }).click();
        await expect(row.getByText('360 kcal')).toBeVisible();
        await archive.getByRole('textbox', { name: 'Cerca alimenti per nome o marca' }).fill(name);
        const readData = () => second.evaluate(async () => (await window.kindeReplicaFixture!.refresh()).data);
        expect((await readData()).customFoods).toMatchObject([{ id: '0', name, kcal: 360 }]);
        expect(receipts()).toBe(2);

        await row.getByRole('button', { name: 'Opzioni' }).click();
        await menu('Duplica').click();
        await expect(archive.getByRole('article', { name: name + ' - 1', exact: true })).toBeVisible();
        await row.getByRole('button', { name: 'Aggiungi ' + name + ' a Pranzo' }).click();
        await expect.poll(receipts).toBe(4);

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

test('keeps the open food draft and the page when another control of the diary saves', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, receipts, allowFirstCommit }) => {
        allowFirstCommit();
        const failures: string[] = [];
        first.on('pageerror', error => failures.push(error.message));
        await first.bringToFront();
        await mountKindePlanning(first);
        await openKindeAccountArchive(first, 'nutrition', 'Pasti');
        const diary = first.getByRole('group', { name: 'Sezione nutrizione account' });
        await diary.getByRole('button', { name: 'Crea alimento' }).click();
        await diary.getByLabel(/^Nome alimento/).fill('Riso in bozza');
        const dayType = diary.getByRole('group', { name: 'Tipo di giornata' });
        // Twenty presses in one turn are still one save.
        await dayType.getByRole('button', { name: 'ON', exact: true }).evaluate((button: HTMLButtonElement) => {
            for (let press = 0; press < 20; press++) button.click();
        });
        await expect(diary.getByRole('heading', { name: 'Giorno ON' })).toBeVisible();
        await expect(diary.getByLabel(/^Nome alimento/)).toHaveValue('Riso in bozza');
        expect(receipts()).toBe(1);
        expect(failures).toEqual([]);
    }, { planningUi: true });
});
