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

const kilos = (page: Page) => page.getByRole('spinbutton', { name: 'Kg' });

test('two guest tabs on one session keep the sets written in both and follow its end', async ({ page, context }) => {
  await enterGuest(page);
  await startSessionWithExercise(page, 'Serie in due schede');
  await page.locator('.session-exercise-summary').click();
  const second = await context.newPage();
  await second.goto('/?tab=training');
  await second.locator('.session-exercise-summary').click();

  await kilos(page).first().fill('80');
  await kilos(page).first().blur();
  await expect(kilos(second).first()).toHaveValue('80');
  // Saving from the other tab rewrites the whole session: 80 must be in it.
  await second.getByRole('button', { name: 'Aggiungi serie' }).click();
  await kilos(second).nth(1).fill('85');
  await kilos(second).nth(1).blur();
  await expect(kilos(page).nth(1)).toHaveValue('85');

  // Leaving either tab used to block both sessions.
  for (const tab of [page, second]) {
    await tab.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    });
    await expect(tab.getByRole('button', { name: 'Termina allenamento' })).toBeVisible();
    await expect(tab.getByText('Persistenza dell’allenamento non confermata')).toHaveCount(0);
  }

  const viewer = await context.newPage();
  await viewer.goto('/?tab=training');
  await viewer.locator('.session-exercise-summary').click();
  await expect(kilos(viewer).first()).toHaveValue('80');
  await expect(kilos(viewer).nth(1)).toHaveValue('85');
  await viewer.getByRole('button', { name: 'Termina allenamento' }).click();
  await viewer.getByRole('button', { name: 'Salva e termina' }).click();
  await expect(viewer.getByText('Allenamento completato')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Allenamento libero' })).toBeVisible();
  await expect(second.getByRole('button', { name: 'Allenamento libero' })).toBeVisible();
});

for (const { subTab, create, field } of [
  { subTab: 'Esercizi', create: 'Crea esercizio', field: 'Nome esercizio' },
  { subTab: 'Schede', create: 'Crea scheda', field: 'Nome scheda' },
]) {
  test(`two guest tabs can both write in the ${subTab} form`, async ({ page, context }) => {
    const open = async (tab: Page) => {
      await tab.getByRole('button', { name: 'Allenamento', exact: true }).click();
      await tab.getByRole('tab', { name: subTab, exact: true }).click();
      const input = tab.getByRole('textbox', { name: field });
      const button = tab.getByRole('button', { name: create });
      await expect(input.or(button).first()).toBeVisible();
      if (!await input.isVisible()) await button.click();
      return input;
    };
    await enterGuest(page);
    const first = await open(page);
    const second = await context.newPage();
    await second.goto('/');
    const other = await open(second);
    await first.fill('Prima scheda');
    await other.fill('Seconda scheda');
    await first.fill('Ultima modifica');
    for (const tab of [page, second]) await expect(tab.locator('.sync-error-toast')).toHaveCount(0);
    await killTab(page);
    await killTab(second);
    const viewer = await context.newPage();
    await viewer.goto('/');
    await expect(await open(viewer)).toHaveValue('Ultima modifica');
  });
}

test('a setup note survives an app closed before its save reaches the archive', async ({ page, context }) => {
  await enterGuest(page);
  await startSessionWithExercise(page, 'Nota alla chiusura');
  const editor = await openField(page, 'setup');
  // The system may end the app at any point after hiding it: no later archive write lands.
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => { throw new DOMException('App closed', 'AbortError'); };
  });
  await editor.fill('Sedile alla quarta tacca');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  });
  await page.close();
  const viewer = await context.newPage();
  await viewer.goto('/?tab=training');
  await expect(await openField(viewer, 'setup')).toHaveValue('Sedile alla quarta tacca');
});

test('a workout ends normally when the app is hidden while it is being saved', async ({ page }) => {
  await enterGuest(page);
  await startSessionWithExercise(page, 'Chiusura in corso');
  await page.getByRole('button', { name: 'Termina allenamento' }).click();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(...args: Parameters<typeof put>) {
      IDBObjectStore.prototype.put = put;
      const request = put.apply(this, args);
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
      return request;
    };
  });
  await page.getByRole('button', { name: 'Salva e termina' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Sessione' }).getByText('Allenamento completato')).toBeVisible();
  await expect(page.locator('.sync-error-toast')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('logbook:v2:guest:sealed:workout'))).toBeNull();
});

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
