import { expect, test } from '../fixtures';

// A device that never passed the invite page.
test.use({ storageState: { cookies: [], origins: [] } });

test('a new device needs a valid invite code, then keeps working offline without it', async ({ page, context }) => {
  const sent: (string | null)[] = [];
  let accept = false;
  await context.route('**/api/auth/session', route => route.fulfill({
    status: 401, json: { error: 'unauthorized' }, headers: { 'cache-control': 'no-store' },
  }));
  await context.route('**/api/auth/invite', async route => {
    sent.push(await route.request().headerValue('x-logbook-invite-code'));
    await route.fulfill({ status: accept ? 204 : 403, headers: { 'cache-control': 'no-store' } });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Accesso su invito' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continua senza account' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Registrati' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Informativa sulla privacy' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');

  const code = page.getByLabel('Codice invito');
  await code.fill('ABCD-EFGH-JKMN');
  await code.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Codice non valido');
  accept = true;
  await page.getByRole('button', { name: 'Continua', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Continua senza account' })).toBeVisible();
  expect(sent).toEqual(['ABCD-EFGH-JKMN', 'ABCD-EFGH-JKMN']);

  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Registrati' })).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Continua senza account' })).toBeVisible();
  expect(sent).toHaveLength(2);
  await context.setOffline(false);

  await page.goto('/?invito=richiesto');
  await expect(page.getByRole('alert')).toContainText('Il codice non è più valido');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('button', { name: 'Registrati' })).toHaveCount(0);
});
