import { expect, test, type Page } from '../fixtures';
import { pauseStorageWrite } from '../storage-write-barrier';
import { openGuestDataSettings, readGuestBackupCopies } from './guest-backup';

const draftPrefix = 'logbook:v2:guest:sealed:draft:buffered';

async function enterGuest(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continua senza account' }).click();
  await expect(page.getByText('Aggiornamento Termini e Privacy')).toBeVisible();
  for (const checkbox of await page.locator('input[type="checkbox"]').all()) {
    await checkbox.check();
  }
  await page.getByRole('button', { name: 'Accetta e Continua' }).click();
  await expect(page.locator('.guest-banner')).toBeVisible();
}

async function startSessionWithExercise(page: Page, exercise: string) {
  await page.getByRole('button', { name: 'Allenamento', exact: true }).click();
  await page.getByRole('tab', { name: 'Esercizi', exact: true }).click();
  await page.getByRole('button', { name: 'Crea esercizio' }).click();
  await page.locator('#exercise-name').fill(exercise);
  await page.locator('#exercise-creation-form').getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Crea esercizio' })).toBeVisible();
  await page.getByRole('tab', { name: 'Sessione', exact: true }).click();
  await page.getByRole('button', { name: 'Allenamento libero' }).click();
  await page.getByRole('button', { name: 'Salta check-in e inizia' }).click();
  await expect(page.getByRole('button', { name: 'Termina allenamento' })).toBeVisible();
  await page.getByPlaceholder('Cerca esercizio per nome...').fill(exercise);
  await page.getByRole('option', { name: new RegExp(exercise) }).click();
}

const editors = {
  note: { open: /nota per la prossima volta/, placeholder: 'Note per la prossima volta (dolori, feedback)...' },
  setup: { open: /^Setup$/, placeholder: 'Es. altezza sedile abituale' },
} as const;

async function openField(page: Page, field: keyof typeof editors) {
  await page.locator('.session-exercise-summary').click();
  await expect(page.locator('.session-exercise-summary')).toHaveAttribute('aria-expanded', 'true');
  const editor = page.getByPlaceholder(editors[field].placeholder);
  // A saved note already opens its own panel.
  if (!await editor.isVisible()) await page.getByRole('button', { name: editors[field].open }).click();
  await expect(editor).toBeVisible();
  return editor;
}

const guestArchive = (page: Page) => page.evaluate(() => new Promise<unknown>((resolve, reject) => {
  const opening = indexedDB.open('keyval-store');
  opening.onerror = () => reject(opening.error);
  opening.onsuccess = () => {
    const reading = opening.result.transaction('keyval').objectStore('keyval').get('logbook:v2:guest');
    reading.onerror = () => reject(reading.error);
    reading.onsuccess = () => { opening.result.close(); resolve(reading.result); };
  };
}));

/** End the tab as the system does: without the last save made when a tab is hidden. */
async function killTab(page: Page) {
  await page.evaluate(() => window.addEventListener('visibilitychange', event => event.stopImmediatePropagation(), true));
  await page.close();
}

const storedDrafts = (page: Page) => page.evaluate(prefix => Object.fromEntries(
  Object.entries(localStorage).filter(([key]) => key.startsWith(prefix))
), draftPrefix);

for (const field of ['note', 'setup'] as const) {
  for (const interleaving of ['stale', 'collision'] as const) {
    test(`two real guest tabs keep the last ${field} edit and the session usable after a ${interleaving} write`, async ({ page, context }) => {
      await enterGuest(page);
      await startSessionWithExercise(page, 'Due schede browser');
      const first = await openField(page, field);
      const second = await context.newPage();
      await second.goto('/?tab=training');
      const secondEditor = await openField(second, field);

      const a = 'Prima scheda: testo non confermato';
      const b = 'Seconda scheda: testo scritto per ultimo';
      if (interleaving === 'collision') {
        const firstBarrier = await pauseStorageWrite(page, draftPrefix);
        const secondBarrier = await pauseStorageWrite(second, draftPrefix);
        const firstEdit = first.fill(a);
        const secondEdit = secondEditor.fill(b);
        // Observe rejections immediately while the protocol boundary is paused.
        const edits = Promise.allSettled([firstEdit, secondEdit]);
        try {
          const [left, right] = await Promise.all([firstBarrier.wait(), secondBarrier.wait()]);
          expect(left.key).toBe(right.key);
          expect(left.previous).toBeNull();
          expect(right.previous).toBeNull();
          expect([left.value, right.value].every(raw => raw.startsWith('tlb-sealed:v1:')
            && !raw.includes(a) && !raw.includes(b))).toBe(true);
          await firstBarrier.release();
          await firstEdit;
          await secondBarrier.release();
          await secondEdit;
        } finally {
          await Promise.all([firstBarrier.dispose(), secondBarrier.dispose()]);
          await edits;
        }
        for (const result of await edits) if (result.status === 'rejected') throw result.reason;
      } else {
        await first.fill(a);
        await secondEditor.fill(b);
      }
      await expect(first).toHaveValue(a);
      await expect(secondEditor).toHaveValue(b);
      expect(Object.keys(await storedDrafts(page))).toHaveLength(1);
      await killTab(page);
      await killTab(second);

      const viewer = await context.newPage();
      await viewer.goto('/?tab=training');
      await expect(viewer.getByRole('button', { name: 'Termina allenamento' })).toBeVisible();
      const editor = await openField(viewer, field);
      await expect(editor).toHaveValue(b);
      const c = 'Continuo dopo la riapertura';
      const archive = await guestArchive(viewer);
      await editor.fill(c);
      await editor.blur();
      await expect.poll(() => storedDrafts(viewer)).toEqual({});
      await expect.poll(() => guestArchive(viewer)).not.toEqual(archive);
      await viewer.reload();
      await expect(await openField(viewer, field)).toHaveValue(c);
    });
  }
}

test('guest data settings remain usable at 320px and offer no recovery copies', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 850 });
  await enterGuest(page);
  await openGuestDataSettings(page);
  await expect(page.getByRole('button', { name: 'Backup JSON', exact: true })).toBeVisible();
  await expect(page.getByText(/copie sul dispositivo|bozze di recupero/i)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

test('a note that no longer decrypts blocks the backup and keeps its bytes', async ({ page, context }) => {
  await enterGuest(page);
  await startSessionWithExercise(page, 'Nota illeggibile');
  const value = 'Nota non confermata';
  await (await openField(page, 'note')).fill(value);
  const [[key, ciphertext]] = Object.entries(await storedDrafts(page));
  expect(ciphertext).not.toContain(value);

  const viewer = await context.newPage();
  const readNotes = async () => Object.entries(await readGuestBackupCopies(viewer))
    .filter(([name]) => name.startsWith('draft:buffered')).map(([, text]) => text);
  expect(await readNotes()).toEqual([value]);
  // A corrupt copy must fail closed, not become an empty draft or be deleted.
  const corrupted = 'synthetically-corrupted-ciphertext';
  await viewer.evaluate(([name, raw]) => localStorage.setItem(name, raw), [key, corrupted]);
  let downloads = 0;
  viewer.on('download', () => { downloads++; });
  await viewer.getByRole('button', { name: 'Backup JSON', exact: true }).click();
  await expect(viewer.getByRole('alertdialog')).toBeVisible();
  expect(downloads).toBe(0);
  expect(await viewer.evaluate(name => localStorage.getItem(name), key)).toBe(corrupted);

  // Restoring exactly the original bytes makes the original value readable again.
  await viewer.evaluate(([name, raw]) => localStorage.setItem(name, raw), [key, ciphertext]);
  expect(await readNotes()).toEqual([value]);
});
