import { expect, test, type Page } from '../fixtures';
import { pauseStorageWrite } from '../storage-write-barrier';
import { readGuestBackupCopies } from './guest-backup';

const draftPrefix = 'logbook:v2:guest:sealed:draft:';

async function enterGuest(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continua senza account' }).click();
  await expect(page.getByText('Aggiornamento Termini e Privacy')).toBeVisible();
  for (const checkbox of await page.locator('input[type="checkbox"]').all()) {
    await checkbox.check();
  }
  await page.getByRole('button', { name: 'Accetta e Continua' }).click();
  await expect(page.getByRole('button', { name: 'Dati e statistiche', exact: true })).toBeVisible();
}

async function openMeasurements(page: Page) {
  await page.getByRole('button', { name: 'Dati e statistiche', exact: true }).click();
  await page.getByRole('tab', { name: 'Misurazioni', exact: true }).click();
  await expect(page.locator('#measure-weight')).toBeVisible();
}

const storedDrafts = (page: Page) => page.evaluate(prefix => Object.fromEntries(
  Object.entries(localStorage).filter(([key]) => key.startsWith(prefix))
), draftPrefix);

const datedWeights = (device: Record<string, string>) => Object.entries(device)
  .filter(([name]) => name.startsWith('draft:')).map(([, raw]) => JSON.parse(raw).values.weight as string);

for (const interleaving of ['stale', 'collision'] as const) {
  test(`two real tabs on one dated form keep the last edit and save again after a ${interleaving} write`, async ({ page, context }) => {
    await enterGuest(page);
    await openMeasurements(page);
    const other = await context.newPage();
    await other.goto('/');
    await openMeasurements(other);

    if (interleaving === 'collision') {
      // Both editors reach the shared key before either write lands.
      const leftBarrier = await pauseStorageWrite(page, draftPrefix);
      const rightBarrier = await pauseStorageWrite(other, draftPrefix);
      const leftEdit = page.locator('#measure-weight').fill('75');
      const rightEdit = other.locator('#measure-weight').fill('76');
      const edits = Promise.allSettled([leftEdit, rightEdit]);
      try {
        const [left, right] = await Promise.all([leftBarrier.wait(), rightBarrier.wait()]);
        expect(left.key).toBe(right.key);
        expect(left.previous).toBeNull();
        expect(right.previous).toBeNull();
        await leftBarrier.release();
        await leftEdit;
        await rightBarrier.release();
        await rightEdit;
      } finally {
        await Promise.all([leftBarrier.dispose(), rightBarrier.dispose()]);
        await edits;
      }
      for (const result of await edits) if (result.status === 'rejected') throw result.reason;
    } else {
      await page.locator('#measure-weight').fill('75');
      await other.locator('#measure-weight').fill('76');
    }
    await expect(page.locator('#measure-weight')).toHaveValue('75');
    await expect(other.locator('#measure-weight')).toHaveValue('76');
    const drafts = await storedDrafts(page);
    expect(Object.keys(drafts)).toHaveLength(1);
    expect(Object.values(drafts).every(raw => raw.startsWith('tlb-sealed:v1:') && !raw.includes('"76"'))).toBe(true);
    await page.close();
    await other.close();

    const reopened = await context.newPage();
    expect(datedWeights(await readGuestBackupCopies(reopened))).toEqual(['76']);
    await openMeasurements(reopened);
    await expect(reopened.locator('#measure-weight')).toHaveValue('76');
    await reopened.locator('#measure-weight').fill('77');
    await reopened.getByRole('button', { name: 'Salva misurazione', exact: true }).click();
    await expect.poll(() => storedDrafts(reopened)).toEqual({});
    await expect(reopened.getByRole('alertdialog')).toHaveCount(0);
    await reopened.reload();
    await openMeasurements(reopened);
    await expect(reopened.locator('#measure-weight')).toHaveValue('77');
  });
}

test('two open tabs can both save the same day, one after the other', async ({ page, context }) => {
  await enterGuest(page);
  await openMeasurements(page);
  const other = await context.newPage();
  await other.goto('/');
  await openMeasurements(other);
  await page.locator('#measure-weight').fill('75');
  await other.locator('#measure-weight').fill('76');

  const later = await storedDrafts(other);
  await page.getByRole('button', { name: 'Salva misurazione', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Modifica misurazione' })).toBeVisible();
  expect(await storedDrafts(page)).toEqual(later);
  await other.getByRole('button', { name: /^Salva/ }).click();
  await expect.poll(() => storedDrafts(other)).toEqual({});
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(other.getByRole('alertdialog')).toHaveCount(0);

  const viewer = await context.newPage();
  await viewer.goto('/');
  await openMeasurements(viewer);
  await expect(viewer.locator('#measure-weight')).toHaveValue('76');
});

test('a dated draft that no longer decrypts is never replaced nor exported as empty', async ({ page, context }) => {
  await enterGuest(page);
  await openMeasurements(page);
  await page.locator('#measure-weight').fill('77');
  const [[key, ciphertext]] = Object.entries(await storedDrafts(page));
  await page.close();

  const viewer = await context.newPage();
  await viewer.goto('/');
  await expect(viewer.getByRole('button', { name: 'Dati e statistiche', exact: true })).toBeVisible();
  const corrupted = 'synthetically-corrupted-ciphertext';
  await viewer.evaluate(([name, raw]) => localStorage.setItem(name, raw), [key, corrupted]);
  await openMeasurements(viewer);
  await expect(viewer.locator('#measure-weight')).toHaveValue('');
  await viewer.locator('#measure-weight').fill('80');
  expect(await storedDrafts(viewer)).toEqual({ [key]: corrupted });

  // The original bytes make the draft usable again.
  await viewer.evaluate(([name, raw]) => localStorage.setItem(name, raw), [key, ciphertext]);
  await viewer.reload();
  await openMeasurements(viewer);
  await expect(viewer.locator('#measure-weight')).toHaveValue('77');
});
