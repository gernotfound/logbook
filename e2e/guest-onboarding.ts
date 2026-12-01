import { expect, type Page } from '@playwright/test';

/** Exercise the real guest entry and legal overlay; no session or storage is shared. */
export async function continueAsGuestWithLegalConsent(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Continua senza account' }).click();
  await expect(page.getByText('Aggiornamento Termini e Privacy')).toBeVisible();
  for (const checkbox of await page.locator('input[type="checkbox"]').all()) {
    await checkbox.check();
  }
  await page.getByRole('button', { name: 'Accetta e Continua' }).click();
  await expect(page.locator('.guest-banner')).toBeVisible();
}
