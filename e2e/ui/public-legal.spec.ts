import { expect, test } from '../fixtures';

// Legal pages are static: they do not require an account or a PWA runtime.
test.use({ serviceWorkers: 'block' });

test('about, privacy and terms are readable anonymously in light and dark mode', async ({ page }) => {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/about.html');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Allenamenti, alimentazione e progressi');
    await expect(page.getByRole('link', { name: 'Informativa sulla privacy' }).first()).toBeVisible();
    await expect(page.locator('#auth-login-box')).toHaveCount(0);
    await expect(page.locator('script')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);

    await page.goto('/privacy.html');
    await expect(page.getByRole('heading', { level: 1, name: 'Informativa sulla privacy' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Registrazione, email e accesso con Google' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('link', { name: 'Informazioni', exact: true })).toBeVisible();
    await expect(page.locator('#auth-login-box')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);

    await page.goto('/terms.html');
    await expect(page.getByRole('heading', { level: 1, name: 'Termini e condizioni' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '2. Accesso, accettazione e maggiore età' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Informativa sulla privacy' }).first()).toBeVisible();
    await expect(page.locator('#auth-login-box')).toHaveCount(0);
    await expect(page.locator('script')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  }
});

test('public documents retain a visible return link without browser navigation controls', async ({ page }) => {
  await page.route('**/api/auth/session', route => route.fulfill({
    status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'unauthorized' }),
  }));
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      for (const path of ['/privacy.html', '/terms.html']) {
        await page.goto(path);
        const back = page.getByRole('link', { name: 'Torna a TheLogBook' });
        await expect(back).toHaveAttribute('href', '/');
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const box = await back.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.y).toBeGreaterThanOrEqual(0);
        expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
        expect(box!.height).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
        await back.click();
        await expect(page.getByRole('heading', { level: 1, name: 'TheLogBook', exact: true })).toBeVisible();
      }
    }
  }
});

test('ordinary login and registration use native same-origin Kinde POST navigation', async ({ page }) => {
  await page.route('**/api/auth/session', route => route.fulfill({
    status: 401, contentType: 'application/json',
    headers: { 'Cache-Control': 'no-store' },
    body: JSON.stringify({ error: 'unauthorized' }),
  }));
  for (const mode of ['login', 'register'] as const) {
    await page.goto('/');
    const origin = new URL(page.url()).origin;
    const path = mode === 'login' ? '/api/auth/kinde/start' : '/api/auth/kinde/register';
    await page.route('**' + path, route => route.fulfill({
      status: 200, contentType: 'text/plain',
      headers: { 'Cache-Control': 'no-store' },
      body: 'Synthetic form target: no provider request',
    }));
    if (mode === 'register') {
      await page.getByRole('button', { name: 'Registrati', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Crea account' })).toBeDisabled();
      await page.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
    }
    const post = page.waitForRequest(request =>
      new URL(request.url()).pathname === path && request.method() === 'POST',
    );
    await Promise.all([
      page.waitForURL('**' + path),
      page.getByRole('button', { name: mode === 'login' ? 'Accedi al tuo account' : 'Crea account' }).click(),
    ]);
    const request = await post;
    expect(request.isNavigationRequest()).toBe(true);
    expect(request.postData() ?? '').toBe('');
    const headers = await request.allHeaders();
    expect(headers.origin).toBe(origin);
    if (headers['sec-fetch-site'] !== undefined) expect(headers['sec-fetch-site']).toBe('same-origin');
  }
});
