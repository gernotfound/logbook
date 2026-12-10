import { expect, test } from '../fixtures';

test.use({ serviceWorkers: 'block', viewport: { width: 320, height: 568 } });

test('published release notice survives Safari-style restore and reconnect without navigation', async ({ page }) => {
  type Release = { version: string; sha: string };
  let override: Release | 'unavailable' | undefined;
  await page.route('**/api/auth/session', route => route.fulfill({
    status: 401, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify({ error: 'unauthorized' }),
  }));
  await page.route('**/version.json', route => {
    if (!override) return route.continue();
    if (override === 'unavailable') return route.fulfill({ status: 503, body: 'unavailable' });
    return route.fulfill({ status: 200, json: override, headers: { 'cache-control': 'no-store' } });
  });
  const firstProbe = page.waitForResponse(response => new URL(response.url()).pathname === '/version.json' && response.ok());
  await page.goto('/');
  const current: Release = await (await firstProbe).json();
  await expect(page.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
  const banner = page.locator('.reload-prompt-toast');
  await expect(banner).toHaveCount(0);
  await page.evaluate(() => { document.documentElement.dataset.noticeRealm = 'original'; });

  const replacement = { ...current, version: current.version + '-notice-test' };
  const emit = async (type: 'pageshow' | 'online') => {
    await page.evaluate(eventType => {
      const event = new Event(eventType);
      if (eventType === 'pageshow') Object.defineProperty(event, 'persisted', { value: true });
      window.dispatchEvent(event);
    }, type);
  };
  override = replacement;
  await emit('pageshow');
  await expect(banner.getByText('Versione ' + replacement.version + ' pubblicata.', { exact: false })).toBeVisible();
  const update = banner.getByRole('button', { name: 'Aggiorna applicazione' });
  await expect(update).toBeVisible();
  const bounds = await update.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.height).toBeGreaterThanOrEqual(44);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(568);
  await banner.getByRole('button', { name: 'Chiudi notifica' }).click();
  await expect(banner).toHaveCount(0);

  override = 'unavailable';
  const unavailable = page.waitForResponse(response => new URL(response.url()).pathname === '/version.json' && response.status() === 503);
  await emit('online');
  await unavailable;
  await expect(banner).toHaveCount(0);
  override = replacement;
  await emit('online');
  await expect(banner.getByText('Nuova versione disponibile', { exact: true })).toBeVisible();
  override = current;
  await emit('online');
  await expect(banner).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-notice-realm', 'original');
  await expect(page.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
});
