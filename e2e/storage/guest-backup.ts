import { readFile } from 'node:fs/promises';
import { expect, type Page } from '../fixtures';

export async function openGuestDataSettings(page: Page) {
  await page.goto('/?tab=settings');
  await expect(page.getByRole('heading', { name: 'Impostazioni', exact: true })).toBeVisible();
  await page.locator('.settings-menu').getByRole('button', { name: /Dati e backup/ }).click();
}

/** Opens the real encrypted device archive in this page and returns the device copies its Backup JSON contains. */
export async function readGuestBackupCopies(page: Page): Promise<Record<string, string>> {
  // The native save dialog cannot be driven here; the app then uses an ordinary download.
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'showSaveFilePicker'); });
  await openGuestDataSettings(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Backup JSON', exact: true }).click(),
  ]);
  const backup = JSON.parse(await readFile(await download.path(), 'utf8')) as { recovery: { device: Record<string, string> } };
  return backup.recovery.device;
}
