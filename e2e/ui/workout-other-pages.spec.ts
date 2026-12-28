import { expect, test } from '../fixtures';
import { continueAsGuestWithLegalConsent } from '../guest-onboarding';
import { expectScreenLocks, observeScreenLock } from '../screen-lock';

test('a guest creates an exercise during the workout: session and screen stay on until its end', async ({ page }) => {
  await observeScreenLock(page);
  await page.goto('/');
  await continueAsGuestWithLegalConsent(page);
  const navigation = page.getByRole('navigation', { name: 'Navigazione principale' });
  await navigation.getByRole('button', { name: 'Allenamento' }).click();
  await page.getByRole('button', { name: 'Allenamento libero' }).click();
  await expectScreenLocks(page, 0);
  await page.getByRole('button', { name: 'Inizia allenamento' }).click();
  await page.getByRole('button', { name: 'Avvia recupero', exact: true }).click();
  await expectScreenLocks(page, 1);

  await page.getByRole('tab', { name: 'Esercizi', exact: true }).click();
  await page.getByRole('button', { name: 'Crea esercizio', exact: true }).click();
  await expectScreenLocks(page, 1);
  await page.getByLabel(/Nome/).first().fill('Rematore nuovo');
  await page.getByRole('button', { name: /Salva|Crea/ }).last().click();
  await expect(page.getByRole('button', { name: 'Crea esercizio', exact: true })).toBeVisible();
  await navigation.getByRole('button', { name: 'Nutrizione' }).click();
  await expectScreenLocks(page, 1);

  // The app reopens on another page: the running workout still holds the screen.
  await page.reload();
  await expect(navigation.getByRole('button', { name: 'Nutrizione' })).toHaveAttribute('aria-current', 'page');
  await expectScreenLocks(page, 1);

  await navigation.getByRole('button', { name: 'Allenamento' }).click();
  await page.getByRole('tab', { name: 'Sessione', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();
  await page.getByPlaceholder('Cerca esercizio per nome...').fill('Rematore nuovo');
  await page.getByRole('option', { name: /Rematore nuovo/ }).click();
  await expect(page.getByRole('button', { name: /^Rematore nuovo/ })).toBeVisible();

  await page.getByRole('button', { name: 'Elimina', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button').last().click();
  await expect(page.getByRole('button', { name: 'Allenamento libero' })).toBeVisible();
  await expectScreenLocks(page, 0);
});
