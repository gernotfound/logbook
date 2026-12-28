import { expect, test, type Page } from '../fixtures';
import { withKindeHostedPwa } from './kindeHostedFixture';
import { openKindeAccountArchive } from './kindeReplicaFixture';
import { acceptHealthConsent, sealedSlotValue, sealedSlotValues, signIn, signOutFromArchive } from './kindePwaAccountFlow';

test('the real P4 App preserves an incomplete encrypted plan through navigation and reload, then discards it after a new login', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts, onlineActivationReceipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'nutrition', 'Pianificazione');
        await expect.poll(onlineActivationReceipts).toBe(1);
        const notes = first.getByRole('textbox', { name: /Note/ });
        const days = first.getByLabel(/Giorni ON/);
        const value = 'Bozza privata non inviata';
        await notes.fill(value);
        await days.fill('');
        await expect(first.getByText(/per ora è solo su questo dispositivo/)).toBeVisible();
        const rawDraft = () => sealedSlotValues(first, ':sealed:draft_nutrition_planning');
        const sealed = await rawDraft();
        expect(sealed).toHaveLength(1);
        expect(sealed[0]).toMatch(/^tlb-sealed:v1:/);
        expect(sealed[0]).not.toContain(value);
        expect(receipts()).toBe(0);
        await first.getByRole('tab', { name: 'Pasti', exact: true }).click();
        await first.getByRole('tab', { name: 'Pianificazione', exact: true }).click();
        await expect(notes).toHaveValue(value);
        await expect(days).toHaveValue('');
        await first.reload();
        await openKindeAccountArchive(first, 'nutrition', 'Pianificazione');
        await expect(notes).toHaveValue(value);
        await expect(days).toHaveValue('');
        expect(await rawDraft()).toEqual(sealed);
        expect(receipts()).toBe(0);

        await second.bringToFront();
        await signIn(second);
        await openKindeAccountArchive(second, 'nutrition', 'Pianificazione');
        await expect(second.getByRole('textbox', { name: /Note/ })).not.toHaveValue(value);
        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openKindeAccountArchive(first, 'nutrition', 'Pianificazione');
        await expect(notes).toHaveValue('');
        // With the draft gone, the field shows the form's starting value, not the discarded blank input.
        await expect(days).toHaveValue('4');
        expect(await rawDraft()).toEqual([]);
        expect(receipts()).toBe(0);
        await notes.fill(value);
        await days.fill('3');
        await first.getByRole('button', { name: 'Salva pianificazione' }).click();
        await expect.poll(receipts).toBe(1);
        await expect(notes).toHaveValue(value);
        await expect(days).toHaveValue('3');
        await expect.poll(rawDraft).toEqual([]);
        expect(onlineActivationReceipts()).toBe(1);
    });
});

test('the real P4 biometric editor keeps an encrypted draft through reload and commits only on explicit save', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, receipts, onlineActivationReceipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        const height = first.getByLabel(/^Altezza/);
        const dob = first.getByLabel('Data di nascita');
        await height.fill('184');
        await dob.fill('2000-01-01');
        await expect(first.getByText('Modifiche non ancora salvate.')).toBeVisible();
        const rawDraft = () => sealedSlotValues(first, ':sealed:draft_profile');
        const sealed = await rawDraft();
        expect(sealed).toHaveLength(1);
        expect(sealed[0]).toMatch(/^tlb-sealed:v1:/);
        expect(sealed[0]).not.toContain('2000-01-01');
        expect(receipts()).toBe(0);
        await first.reload();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(height).toHaveValue('184');
        await expect(dob).toHaveValue('2000-01-01');
        expect(await rawDraft()).toEqual(sealed);
        expect(receipts()).toBe(0);
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);
        await expect(height).toHaveValue('184');
        await expect(dob).toHaveValue('2000-01-01');
        await expect.poll(rawDraft).toEqual([]);
        expect(onlineActivationReceipts()).toBe(1);

        // A draft that never reached the server is lost only after a warning.
        await height.fill('190');
        await expect.poll(async () => (await rawDraft()).length).toBe(1);
        await signOutFromArchive(first, true);
        await signIn(first);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(height).toHaveValue('184');
        expect(receipts()).toBe(1);
    });
});

test('P4 shows the current profile when a saved field diverges and saves only a fresh edit', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        const height = first.getByLabel(/^Altezza/);
        const dob = first.getByLabel('Data di nascita');
        await height.fill('184');
        await dob.fill('2000-01-01');
        const rawDraft = () => sealedSlotValues(first, ':sealed:draft_profile');
        const original = await rawDraft();
        expect(original).toHaveLength(1);
        expect(receipts()).toBe(0);

        await second.bringToFront();
        await signIn(second);
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await second.getByLabel(/^Altezza/).fill('190');
        await second.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(height).toHaveValue('190');
        await expect(dob).toHaveValue('');
        await expect(first.getByText(/Per i campi in conflitto sono visibili i dati attuali/)).toHaveCount(0);
        await expect(first.getByRole('button', { name: /Confronta bozza/ })).toHaveCount(0);
        expect(await rawDraft()).toEqual([]);
        expect(receipts()).toBe(1);

        await height.fill('191');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(2);
        await expect(height).toHaveValue('191');
        await expect(dob).toHaveValue('');
        await expect.poll(rawDraft).toEqual([]);
    });
});

test('P4 prefers verified steps and discards the divergent draft', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        const date = '2026-10-12';
        const openSteps = async (page: Page) => {
            await openKindeAccountArchive(page, 'data', 'Attività');
            await page.getByLabel('Giorno attività').fill(date);
            const steps = page.getByRole('region', { name: 'Passi account' });
            await steps.getByRole('button', { name: /^(Inserisci|Modifica) passi$/ }).click();
            return steps;
        };
        const steps = await openSteps(first);
        const input = steps.getByRole('spinbutton', { name: 'Numero di passi' });
        await input.fill('6000');
        const rawDraft = () => sealedSlotValue(first, ':sealed:draft:activity-steps:' + date);
        const disputed = await rawDraft();
        expect(disputed).toMatch(/^tlb-sealed:v1:/);

        await second.bringToFront();
        await signIn(second);
        const secondSteps = await openSteps(second);
        await secondSteps.getByRole('spinbutton', { name: 'Numero di passi' }).fill('7000');
        await secondSteps.getByRole('button', { name: 'Salva passi' }).click();
        await expect.poll(receipts).toBe(1);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openSteps(first);
        await expect(input).toHaveValue('7000');
        await expect(steps.getByText('La bozza precedente resta nella copia di recupero.')).toHaveCount(0);
        expect(await rawDraft()).not.toBe(disputed);
        expect(receipts()).toBe(1);
        await input.fill('8000');
        await steps.getByRole('button', { name: 'Salva passi' }).click();
        await expect.poll(receipts).toBe(2);
        await expect(steps.getByText(/^8[.\s]?000 passi$/)).toBeVisible();
        await expect.poll(rawDraft).toBeNull();
    });
});

test('P4 reopens verified cardio instead of a divergent device draft', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        const date = '2026-10-12';
        const openCardio = async (page: Page) => {
            await openKindeAccountArchive(page, 'data', 'Attività');
            await page.getByLabel('Giorno attività').fill(date);
            return page.getByRole('region', { name: 'Cardio del giorno' });
        };
        const cardio = await openCardio(first);
        const duration = cardio.getByRole('spinbutton', { name: 'Durata (min)' });
        const edit = cardio.getByRole('button', { name: 'Modifica Camminata' });
        const save = cardio.getByRole('button', { name: 'Salva cardio' });
        await cardio.getByRole('button', { name: 'Aggiungi cardio' }).click();
        await cardio.getByRole('combobox', { name: /^Modalità/ }).selectOption('walk');
        await duration.fill('30');
        await cardio.getByRole('combobox', { name: /^Intensità/ }).selectOption('moderate');
        await save.click();
        await expect.poll(receipts).toBe(1);

        await edit.click();
        await duration.fill('25');
        const rawDraft = () => sealedSlotValue(first, ':sealed:draft:activity-cardio:' + date);
        const older = await rawDraft();
        expect(older).toMatch(/^tlb-sealed:v1:/);

        await second.bringToFront();
        await signIn(second);
        const other = await openCardio(second);
        await other.getByRole('button', { name: 'Modifica Camminata' }).click();
        await other.getByRole('spinbutton', { name: 'Durata (min)' }).fill('40');
        await other.getByRole('button', { name: 'Salva cardio' }).click();
        await expect.poll(receipts).toBe(2);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openCardio(first);
        await edit.click();
        await expect(duration).toHaveValue('40');
        await expect(cardio.getByText('La bozza precedente resta nella copia di recupero.')).toHaveCount(0);
        expect(await rawDraft()).not.toBe(older);
        expect(receipts()).toBe(2);
        await duration.fill('45');
        await save.click();
        await expect.poll(receipts).toBe(3);
        await expect(cardio.getByText(/45 min/)).toBeVisible();
        await expect.poll(rawDraft).toBeNull();
    });
});

test('P4 reopens the verified exercise and preserves a divergent local copy', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'training', 'Esercizi');
        const editor = first.getByRole('region', { name: 'Modulo esercizio account' });
        const name = editor.getByRole('textbox', { name: 'Nome esercizio' });
        const save = editor.getByRole('button', { name: 'Salva', exact: true });
        const edit = async (page: Page, exercise: string) => {
            await page.getByRole('button', { name: 'Apri dettaglio di ' + exercise, exact: true }).click();
            await page.getByRole('region', { name: 'Dettaglio esercizio' }).getByRole('button', { name: 'Modifica', exact: true }).click();
        };

        await first.getByRole('button', { name: 'Crea esercizio' }).click();
        await name.fill('Rematore sintetico');
        await save.click();
        await expect.poll(receipts).toBe(1);
        await edit(first, 'Rematore sintetico');
        await name.fill('Bozza rematore');

        await second.bringToFront();
        await signIn(second);
        await openKindeAccountArchive(second, 'training', 'Esercizi');
        await edit(second, 'Rematore sintetico');
        await second.getByRole('textbox', { name: 'Nome esercizio' }).fill('Rematore aggiornato');
        await second.getByRole('region', { name: 'Modulo esercizio account' }).getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(receipts).toBe(2);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openKindeAccountArchive(first, 'training', 'Esercizi');
        await edit(first, 'Rematore aggiornato');
        await expect(name).toHaveValue('Rematore aggiornato');
        await expect(editor.getByText('La bozza precedente resta nella copia di recupero.')).toHaveCount(0);
        expect(receipts()).toBe(2);
        await name.fill('Rematore confermato');
        await save.click();
        await expect.poll(receipts).toBe(3);
        await expect(first.getByRole('region', { name: 'Dettaglio esercizio' }).getByRole('heading', { name: 'Rematore confermato' })).toBeVisible();
    });
});

test('P4 reopens the verified routine when its local draft diverges', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        const openRoutines = async (page: Page) => {
            await openKindeAccountArchive(page, 'training', 'Schede');
            return page.getByRole('region', { name: 'Schede allenamento account' });
        };
        const routines = await openRoutines(first);
        const editor = routines.getByRole('region', { name: 'Modulo scheda account' });
        const name = editor.getByRole('textbox', { name: 'Nome scheda' });
        const save = editor.getByRole('button', { name: /^Salva(?: modifiche)?$/ });
        const edit = async (list: typeof routines) => {
            await list.getByRole('button', { name: 'Opzioni' }).click();
            await list.getByRole('menuitem', { name: 'Modifica' }).click();
        };

        await routines.getByRole('button', { name: 'Crea scheda' }).click();
        await name.fill('Scheda sintetica');
        await save.click();
        await expect.poll(receipts).toBe(1);
        await edit(routines);
        await name.fill('Scheda in bozza');

        await second.bringToFront();
        await signIn(second);
        const other = await openRoutines(second);
        await edit(other);
        await other.getByRole('textbox', { name: 'Nome scheda' }).fill('Scheda aggiornata');
        await other.getByRole('region', { name: 'Modulo scheda account' }).getByRole('button', { name: /^Salva(?: modifiche)?$/ }).click();
        await expect.poll(receipts).toBe(2);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openRoutines(first);
        await edit(routines);
        await expect(name).toHaveValue('Scheda aggiornata');
        await expect(editor.getByText('La bozza precedente resta nella copia di recupero.')).toHaveCount(0);
        expect(receipts()).toBe(2);
        await name.fill('Scheda confermata');
        await save.click();
        await expect.poll(receipts).toBe(3);
        await expect(routines.getByText('Scheda confermata', { exact: true })).toBeVisible();
    });
});

test('P4 reopens the verified training cycle and keeps its routine', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'training', 'Schede');
        await first.getByRole('button', { name: 'Crea scheda' }).click();
        const routine = first.getByRole('region', { name: 'Modulo scheda account' });
        await routine.getByRole('textbox', { name: 'Nome scheda' }).fill('Scheda del ciclo');
        await routine.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(receipts).toBe(1);

        const openCycles = async (page: Page) => {
            await openKindeAccountArchive(page, 'training', 'Pianificazione');
            return page.getByRole('region', { name: 'Cicli di allenamento account' });
        };
        const cycles = await openCycles(first);
        const name = cycles.getByLabel('Nome ciclo', { exact: true });
        const edit = async (list: typeof cycles, title: string) => {
            const cycle = list.getByRole('article').filter({ hasText: title });
            await cycle.getByRole('button', { name: 'Opzioni' }).click();
            await cycle.getByRole('menuitem', { name: 'Modifica' }).click();
        };
        await cycles.getByRole('button', { name: 'Crea ciclo' }).click();
        await name.fill('Ciclo sintetico');
        await cycles.getByRole('combobox', { name: 'Aggiungi scheda alla sequenza' }).fill('Scheda del ciclo');
        await cycles.getByRole('option', { name: /Scheda del ciclo/ }).click();
        await cycles.getByRole('button', { name: 'Salva ciclo', exact: true }).click();
        await expect.poll(receipts).toBe(2);

        await edit(cycles, 'Ciclo sintetico');
        await name.fill('Ciclo in bozza');
        await second.bringToFront();
        await signIn(second);
        const other = await openCycles(second);
        await edit(other, 'Ciclo sintetico');
        await other.getByLabel('Nome ciclo', { exact: true }).fill('Ciclo aggiornato');
        await other.getByRole('button', { name: 'Salva modifiche', exact: true }).click();
        await expect.poll(receipts).toBe(3);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openCycles(first);
        await edit(cycles, 'Ciclo aggiornato');
        await expect(name).toHaveValue('Ciclo aggiornato');
        await expect(cycles.getByRole('heading', { name: 'Sequenza rotazione schede (1)' })).toBeVisible();
        await expect(cycles.getByText('La bozza precedente resta nella copia di recupero.')).toHaveCount(0);
        expect(receipts()).toBe(3);
        await name.fill('Ciclo confermato');
        await cycles.getByRole('button', { name: 'Salva modifiche', exact: true }).click();
        await expect.poll(receipts).toBe(4);
        await expect(cycles.getByRole('article').filter({ hasText: 'Ciclo confermato' })).toBeVisible();
    });
});

test('P4 reopens verified workout history and discards the conflicting edit', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'training', 'Sessione');
        const workout = first.getByRole('region', { name: 'Allenamento account', exact: true });
        await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
        await workout.getByRole('button', { name: 'Energia: 4 su 5' }).click();
        await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
        await workout.getByRole('button', { name: 'Termina allenamento', exact: true }).click();
        await workout.getByRole('button', { name: 'Umore: 4 su 5' }).click();
        await workout.getByRole('button', { name: 'Salva e termina', exact: true }).click();
        await expect.poll(receipts).toBe(1);
        await workout.getByRole('dialog').getByRole('button', { name: 'Chiudi e torna alla Home' }).click();

        const editHistory = async (page: Page) => {
            await openKindeAccountArchive(page, 'training', 'Storico');
            await page.getByRole('article').getByRole('button', { name: 'Opzioni' }).click();
            await page.getByRole('menuitem', { name: 'Modifica allenamento' }).click();
            return page.getByRole('region', { name: 'Editor dello storico allenamenti' });
        };
        const editor = await editHistory(first);
        const water = editor.getByLabel('Acqua bevuta (litri)');
        await water.fill('0.5');
        const rawDraft = () => sealedSlotValue(first, ':sealed:draft:history-workout');
        const older = await rawDraft();
        expect(older).toMatch(/^tlb-sealed:v1:/);

        await second.bringToFront();
        await signIn(second);
        const other = await editHistory(second);
        await other.getByLabel('Acqua bevuta (litri)').fill('1.5');
        await other.getByRole('button', { name: 'Salva modifiche', exact: true }).click();
        await expect.poll(receipts).toBe(2);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await editHistory(first);
        await expect(water).toHaveValue('1.5');
        await expect(editor.getByText('La bozza precedente resta nella copia di recupero.')).toHaveCount(0);
        expect(await rawDraft()).toBeNull();
        expect(receipts()).toBe(2);
        await water.fill('2');
        await editor.getByRole('button', { name: 'Salva modifiche', exact: true }).click();
        await expect.poll(receipts).toBe(3);
        await expect(first.getByText('1 sessione registrata', { exact: true })).toBeVisible();
        await expect.poll(rawDraft).toBeNull();
    });
});

test('P4 continues a workout after a sign-in elsewhere and keeps both sessions', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        const open = async (page: Page) => {
            await openKindeAccountArchive(page, 'training', 'Sessione');
            return page.getByRole('region', { name: 'Allenamento account', exact: true });
        };
        const start = async (workout: ReturnType<Page['getByRole']>) => {
            await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
            await workout.getByRole('button', { name: 'Energia: 4 su 5' }).click();
            await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
        };
        const finish = async (workout: ReturnType<Page['getByRole']>) => {
            await workout.getByRole('button', { name: 'Termina allenamento', exact: true }).click();
            await workout.getByRole('button', { name: 'Salva e termina', exact: true }).click();
        };
        const firstWorkout = await open(first);
        await start(firstWorkout);
        await firstWorkout.getByRole('button', { name: 'Avvia recupero', exact: true }).click();
        await expect(firstWorkout.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();

        // The session belongs to the device where it is carried out.
        await second.bringToFront();
        await signIn(second);
        const secondWorkout = await open(second);
        await start(secondWorkout);
        await finish(secondWorkout);
        await expect.poll(receipts).toBe(1);

        await first.bringToFront();
        await first.reload();
        await expect(first.getByText(/allenamento non ancora salvato online su questo dispositivo/)).toBeVisible();
        await expect(firstWorkout).toHaveCount(0);
        await signIn(first);
        await open(first);
        await expect(firstWorkout.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();
        expect(receipts()).toBe(1);
        await finish(firstWorkout);
        await expect.poll(receipts).toBe(2);
        await firstWorkout.getByRole('dialog').getByRole('button', { name: 'Chiudi e torna alla Home' }).click();
        await openKindeAccountArchive(first, 'training', 'Storico');
        await expect(first.getByText('2 sessioni registrate', { exact: true })).toBeVisible();
    });
});

test('P4 food creation shares one encrypted draft between archive and meals, without automatic save', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'nutrition', 'Alimenti');
        await first.getByRole('button', { name: 'Crea alimento', exact: true }).click();
        await first.getByLabel('Nome alimento *').fill('Alimento privato');
        await first.getByLabel('Pro (g)', { exact: true }).fill('5');
        const rawDraft = () => sealedSlotValues(first, ':sealed:draft_custom_food');
        const sealed = await rawDraft();
        expect(sealed).toHaveLength(1);
        expect(sealed[0]).toMatch(/^tlb-sealed:v1:/);
        expect(sealed[0]).not.toContain('Alimento privato');
        expect(receipts()).toBe(0);
        await first.getByRole('tab', { name: 'Pasti' }).click();
        await expect(first.getByLabel('Nome alimento *')).toHaveCount(0);
        await first.getByRole('button', { name: 'Riprendi', exact: true }).click();
        await expect(first.getByRole('tab', { name: 'Alimenti', selected: true })).toBeVisible();
        await expect(first.getByLabel('Nome alimento *')).toHaveValue('Alimento privato');
        await expect(first.getByLabel('Pro (g)', { exact: true })).toHaveValue('5');
        await first.getByRole('tab', { name: 'Storico', exact: true }).click();
        await first.getByRole('tab', { name: 'Alimenti', exact: true }).click();
        await expect(first.getByLabel('Nome alimento *')).toHaveValue('Alimento privato');
        expect(await rawDraft()).toEqual(sealed);
        await first.reload();
        await openKindeAccountArchive(first, 'nutrition', 'Alimenti');
        await expect(first.getByLabel('Nome alimento *')).toHaveValue('Alimento privato');
        expect(await rawDraft()).toEqual(sealed);
        expect(receipts()).toBe(0);
        await first.getByLabel('Carbo (g)', { exact: true }).fill('20');
        await first.getByLabel('Grassi (g)', { exact: true }).fill('0');
        await first.getByRole('button', { name: 'Salva alimento', exact: true }).click();
        await expect.poll(receipts).toBe(1);
        await expect.poll(rawDraft).toEqual([]);
        await expect(first.getByText('Alimento privato', { exact: true })).toBeVisible();
    });
});

test('P4 keeps the page and its position while a save is running', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'nutrition', 'Alimenti');
        await first.getByRole('button', { name: 'Crea alimento', exact: true }).click();
        await first.getByLabel('Nome alimento *').fill('Alimento sintetico');
        await first.getByLabel('Pro (g)', { exact: true }).fill('5');
        await first.getByLabel('Carbo (g)', { exact: true }).fill('20');
        await first.getByLabel('Grassi (g)', { exact: true }).fill('0');
        await first.getByRole('button', { name: 'Salva alimento', exact: true }).click();
        await expect.poll(receipts).toBe(1);
        await first.getByRole('button', { name: 'Aggiungi Alimento sintetico a Spuntini' }).click();
        await expect.poll(receipts).toBe(2);
        await openKindeAccountArchive(first, 'nutrition', 'Pasti');
        await first.setViewportSize({ width: 390, height: 500 });

        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        await first.route('**/online/commit', async route => { await held; await route.fallback(); });
        const meal = first.getByRole('button', { name: 'Modifica porzione di Alimento sintetico' });
        await first.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
        const scroll = () => first.evaluate(() => window.scrollY);
        await meal.click();
        await first.getByLabel(/^Quantità \(/).fill('50');
        const save = first.getByRole('button', { name: 'Salva', exact: true });
        await save.scrollIntoViewIfNeeded();
        const before = await scroll();
        expect(before).toBeGreaterThan(100);
        await save.click();
        const notice = first.getByText('Salvataggio in corso…', { exact: true });
        await expect(notice).toBeVisible();
        await expect(first.getByRole('heading', { name: 'Spuntini' })).toBeVisible();
        expect(await scroll()).toBe(before);
        // Not editable meanwhile: a second press cannot reach the button.
        expect(await save.evaluate(button => {
            const { x, y, width, height } = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        })).toBe(false);

        release();
        await expect(notice).toHaveCount(0);
        await expect(meal).toContainText('50');
        await expect(first.getByRole('heading', { name: 'Spuntini' })).toBeInViewport();
        expect(await scroll()).toBeGreaterThan(0);
        expect(receipts()).toBe(3);
    });
});

test('P4 resumes a compatible portion draft and discards a divergent copy', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'nutrition', 'Alimenti');
        await first.getByRole('button', { name: 'Crea alimento', exact: true }).click();
        await first.getByLabel('Nome alimento *').fill('Pasto sintetico');
        await first.getByLabel('Pro (g)', { exact: true }).fill('10');
        await first.getByLabel('Carbo (g)', { exact: true }).fill('20');
        await first.getByLabel('Grassi (g)', { exact: true }).fill('5');
        await first.getByRole('button', { name: 'Salva alimento', exact: true }).click();
        await expect.poll(receipts).toBe(1);
        await first.getByRole('button', { name: 'Aggiungi Pasto sintetico a Pranzo' }).click();
        await expect.poll(receipts).toBe(2);
        await openKindeAccountArchive(first, 'nutrition', 'Pasti');
        await first.getByRole('button', { name: 'Modifica porzione di Pasto sintetico' }).click();
        await first.getByRole('button', { name: 'Chiudi modifica porzione' }).click();
        await expect(first.getByRole('button', { name: 'Riprendi', exact: true })).toHaveCount(0);
        await first.getByRole('button', { name: 'Modifica porzione di Pasto sintetico' }).click();
        const quantity = first.getByLabel(/^Quantità \(/);
        await quantity.fill('');
        await first.getByLabel('Pasto', { exact: true }).selectOption('Cena');
        const rawDraft = () => sealedSlotValues(first, ':sealed:draft_meal_portion');
        const sealed = await rawDraft();
        expect(sealed).toHaveLength(1);
        expect(sealed[0]).toMatch(/^tlb-sealed:v1:/);
        expect(receipts()).toBe(2);
        await first.getByRole('tab', { name: 'Storico', exact: true }).click();
        await first.reload();
        await openKindeAccountArchive(first, 'nutrition', 'Pasti');
        await expect(quantity).toHaveValue('');
        await expect(first.getByLabel('Pasto', { exact: true })).toHaveValue('Cena');
        expect(await rawDraft()).toEqual(sealed);
        expect(receipts()).toBe(2);
        await quantity.fill('150');
        await first.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(receipts).toBe(3);
        await expect.poll(rawDraft).toEqual([]);
        const editPortion = (page: Page) => page.getByRole('button', { name: 'Modifica porzione di Pasto sintetico' });
        await expect(editPortion(first)).toContainText('150');
        await editPortion(first).click();
        await quantity.fill('170');
        const prior = await rawDraft();
        expect(prior[0]).toMatch(/^tlb-sealed:v1:/);

        await second.bringToFront();
        await signIn(second);
        await openKindeAccountArchive(second, 'nutrition', 'Pasti');
        await editPortion(second).click();
        await second.getByLabel(/^Quantità \(/).fill('190');
        await second.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(receipts).toBe(4);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openKindeAccountArchive(first, 'nutrition', 'Pasti');
        await expect(editPortion(first)).toContainText('190');
        await expect(first.getByRole('region', { name: 'Bozza locale divergente' })).toHaveCount(0);
        await expect(first.getByRole('button', { name: 'Riprendi', exact: true })).toHaveCount(0);
        await expect(quantity).toHaveCount(0);
        expect(await rawDraft()).toEqual([]);
        expect(receipts()).toBe(4);
        await editPortion(first).click();
        await expect(quantity).toHaveValue('190');
        await quantity.fill('210');
        await first.getByRole('button', { name: 'Chiudi modifica porzione' }).click();
        await first.getByRole('alertdialog', { name: 'Uscire senza salvare' }).getByRole('button', { name: 'Esci' }).click();
        await expect(quantity).toHaveCount(0);
        await expect.poll(rawDraft).toEqual([]);
        await editPortion(first).click();
        await expect(quantity).toHaveValue('190');
        await quantity.fill('200');
        await first.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(receipts).toBe(5);
        await expect(editPortion(first)).toContainText('200');
        await expect.poll(rawDraft).toEqual([]);
    });
});

test('P4 supplement form and separate dated amounts survive navigation, reload and individual ACK', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'nutrition', 'Integratori');
        await first.getByRole('button', { name: /Nuovo integratore/ }).click();
        await first.getByLabel('Nome integratore').fill('Integratore sintetico');
        await first.getByLabel('Dose singola (opzionale)').fill('2');
        await first.reload();
        await openKindeAccountArchive(first, 'nutrition', 'Integratori');
        await expect(first.getByLabel('Nome integratore')).toHaveValue('Integratore sintetico');
        const rawDraft = () => sealedSlotValues(first, ':sealed:draft_supplements');
        const sealed = await rawDraft();
        expect(sealed).toHaveLength(1);
        expect(sealed[0]).toMatch(/^tlb-sealed:v1:/);
        expect(sealed[0]).not.toContain('Integratore sintetico');
        expect(receipts()).toBe(0);
        await first.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(receipts).toBe(1);
        await expect.poll(rawDraft).toEqual([]);
        const amount = first.getByLabel('Quantità assunzione Integratore sintetico');
        await amount.fill('3');
        await first.getByRole('button', { name: /Giorno precedente/ }).click();
        await expect(amount).toHaveValue('2');
        await amount.fill('4');
        await first.getByRole('tab', { name: 'Pasti', exact: true }).click();
        await first.reload();
        await openKindeAccountArchive(first, 'nutrition', 'Integratori');
        await expect(amount).toHaveValue('3');
        expect(receipts()).toBe(1);
        await first.getByRole('button', { name: 'Aggiungi', exact: true }).click();
        await expect.poll(receipts).toBe(2);
        await expect(amount).toHaveValue('2');
        expect(await rawDraft()).toHaveLength(1);
        await first.getByRole('button', { name: /Giorno precedente/ }).click();
        await expect(amount).toHaveValue('4');
        await first.getByRole('button', { name: 'Aggiungi', exact: true }).click();
        await expect.poll(receipts).toBe(3);
        await expect.poll(rawDraft).toEqual([]);
    });
});


test('a saved measurement shows at once on its day and a reload stays on the open page', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'data', 'Misurazioni');
        const measurements = first.getByRole('region', { name: 'Misurazioni corporee account' });
        const today = await measurements.getByLabel('Data della misurazione').inputValue();
        const open = measurements.getByRole('button', { name: 'Inserisci misurazione' });
        await open.click();
        await measurements.getByLabel(/^Peso/).fill('79');
        await expect(measurements.getByText(/bozza/i)).toHaveCount(0);
        await measurements.getByRole('button', { name: 'Annulla', exact: true }).click();
        await first.getByRole('alertdialog', { name: 'Uscire senza salvare' }).getByRole('button', { name: 'Esci' }).click();
        await expect(open).toBeVisible();
        expect(await sealedSlotValues(first, ':sealed:draft_measurement')).toEqual([]);
        expect(receipts()).toBe(0);
        const save = async (weight: string) => {
            await open.click();
            await expect(measurements.getByLabel(/^Peso/)).toHaveValue('');
            await measurements.getByLabel(/^Peso/).fill(weight);
            await measurements.getByLabel(/^Percentuale di massa grassa/).fill('18.4');
            await measurements.getByRole('button', { name: 'Salva misurazione' }).click();
            await expect(measurements.getByText(weight.replace('.', ',') + ' kg', { exact: true })).toBeVisible();
            await expect(measurements.getByText('BF · inserita a mano')).toBeVisible();
            await expect(measurements.getByRole('button', { name: 'Modifica', exact: true })).toBeVisible();
            await expect(measurements.getByText(/bozza|riprendi/i)).toHaveCount(0);
        };
        await save('80.5');
        await measurements.getByRole('button', { name: /giorno precedente/i }).click();
        await save('81.2');
        await expect(measurements.getByLabel('Data della misurazione')).not.toHaveValue(today);
        expect(receipts()).toBe(2);

        const nav = first.getByRole('navigation', { name: 'Navigazione principale' });
        await first.reload();
        await expect(nav.getByRole('button', { name: 'Dati' })).toHaveAttribute('aria-current', 'page');
        await expect(measurements.getByText('80,5 kg', { exact: true })).toBeVisible();
        // The open page is recorded a few milliseconds after it changes: a reload
        // sent by the browser driver can be faster than any person.
        const recorded = () => first.evaluate(() => sessionStorage.getItem('logbook:account-diary-route'));
        await first.getByRole('tab', { name: 'Biometria' }).click();
        await expect.poll(recorded).toContain('"dataTab":"biometry"');
        await first.reload();
        await expect(first.getByRole('tab', { name: 'Biometria', selected: true })).toBeVisible();
        await nav.getByRole('button', { name: 'Home' }).click();
        await first.getByRole('button', { name: 'Apri impostazioni' }).click();
        await first.getByRole('button', { name: /Applicazione/ }).click();
        await expect(first.getByRole('heading', { name: 'Applicazione' })).toBeVisible();
        await expect.poll(recorded).toContain('"settings":"application"');
        await first.reload();
        await expect(first.getByRole('heading', { name: 'Applicazione' })).toBeVisible();
    });
});
