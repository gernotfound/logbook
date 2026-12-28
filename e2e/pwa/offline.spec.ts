import { test, expect } from '../fixtures';
import { continueAsGuestWithLegalConsent } from '../guest-onboarding';

test.describe('Offline scenarios & Background suspension', () => {
  test('unreadable ownership storage renders the recovery barrier instead of mounting account data', async ({ page }) => {
    await page.addInitScript(() => {
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key: string) {
        if (key === 'logbook_is_guest') throw new DOMException('Owner storage blocked', 'SecurityError');
        return read.call(this, key);
      };
    });
    await page.goto('/');
    await expect(page.locator('#storage-unavailable')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'I dati su questo dispositivo non si aprono' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Riprova' })).toBeVisible();
    await expect(page.locator('#view-training')).toHaveCount(0);
  });

  test('first service-worker installation is not an available update', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Continua senza account' })).toBeVisible();
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    const registration = await page.evaluate(async () => {
      const current = await navigator.serviceWorker.getRegistration();
      return { active: current?.active?.state, waiting: Boolean(current?.waiting) };
    });
    expect(registration).toEqual({ active: 'activated', waiting: false });
    await expect(page.locator('.reload-prompt-toast')).toHaveCount(0);
    await continueAsGuestWithLegalConsent(page);
    await page.getByRole('button', { name: 'Allenamento', exact: true }).click();
    await page.getByRole('tab', { name: 'Sessione', exact: true }).click();
    await page.getByRole('button', { name: 'Allenamento libero' }).click();
    await page.getByRole('button', { name: 'Salta check-in e inizia' }).click();
    await expect(page.locator('.workout-sticky-timer')).toBeVisible();
    await expect(page.locator('.reload-prompt-toast')).toHaveCount(0);
  });

  test('Local workout and durable UserData survive offline page loss', async ({ page, context }) => {
    // 1. Apri l'app
    await page.goto('/');

    // 2. Assicurati che l'app sia caricata e pronta
    await expect(page.getByRole('heading', { name: 'TheLogBook' })).toBeVisible();

    // Authenticate as guest with the real legal consent step.
    await continueAsGuestWithLegalConsent(page);

    // Attendiamo di essere loggati e vedere la navbar
    await expect(page.locator('button[aria-label="Allenamento"]')).toBeVisible();

    // 4. Naviga alla tab Allenamento (tramite la Bottom Nav)
    await page.click('button[aria-label="Allenamento"]');

    // 5. Crea una scheda vuota: è UserData persistito nell'envelope IndexedDB.
    await page.click('button.sub-nav-btn:has-text("Schede")');
    await page.getByRole('button', { name: 'Crea scheda' }).click();
    await page.fill('input[placeholder="Nome scheda"]', 'Scheda E2E Offline');
    await page.click('#routine-creation-form button:has-text("Salva")');
    await expect(page.getByText('Scheda E2E Offline', { exact: true })).toBeVisible();

    // 6. Torna alla vista Sessione
    await page.click('button.sub-nav-btn:has-text("Sessione")');

    // 7. Avvia la scheda direttamente dall'archivio e completa il check-in.
    await page.locator('#view-training').getByRole('button', { name: /Scheda E2E Offline/ }).click();
    await page.getByRole('button', { name: 'Salta check-in e inizia' }).click();
    await expect(page.getByRole('button', { name: 'Termina allenamento' })).toBeVisible();

    // 8. Vai offline
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await context.setOffline(true);

    // 9. Simula la sospensione del thread/tab per il device-local snapshot.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        value: 'hidden',
        writable: true
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // 10. Distruggi il JS realm e riapri offline: nessuna memoria di modulo può sopravvivere.
    await page.close();
    const newPage = await context.newPage();
    await newPage.goto('/');

    await newPage.click('button[aria-label="Allenamento"]');

    // UserData deve provenire dalla copia IndexedDB, non dal vecchio heap JavaScript.
    await newPage.click('button.sub-nav-btn:has-text("Schede")');
    await expect(newPage.getByText('Scheda E2E Offline', { exact: true })).toBeVisible();

    // Anche il workout device-local deve sopravvivere.
    await newPage.click('button.sub-nav-btn:has-text("Sessione")');
    await expect(newPage.getByRole('button', { name: 'Termina allenamento' })).toBeVisible();

    // 11. Termina l'allenamento
    await newPage.getByRole('button', { name: 'Termina allenamento' }).click();
    await expect(newPage.getByRole('heading', { name: /andato l.allenamento/i })).toBeVisible();
    await newPage.getByRole('button', { name: 'Salva e termina' }).click();
    await expect(newPage.getByRole('dialog', { name: /Scheda E2E Offline/ })).toBeVisible();
    await newPage.getByRole('dialog').getByRole('button', { name: 'Chiudi', exact: true }).click();
    await newPage.click('button[aria-label="Allenamento"]');
    await expect(newPage.locator('#view-training').getByRole('button', { name: /Scheda E2E Offline/ })).toBeVisible();
  });

  test('PWA shortcut query reopens the precached app shell while offline', async ({ page, context }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'TheLogBook' })).toBeVisible();

    // Registration also runs on the login screen, before an owner is selected.
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

    await continueAsGuestWithLegalConsent(page);
    await expect(page.locator('button[aria-label="Allenamento"]')).toBeVisible();

    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await context.setOffline(true);

    // Manifest icon URLs have revision queries, while the precache stores the
    // underlying files. Verify that the installed worker resolves both offline.
    const cachedAssets = await page.evaluate(async () => {
      const response = await fetch('/manifest.webmanifest');
      const manifest = await response.json() as {
        id: string;
        start_url: string;
        scope: string;
        shortcuts: Array<{ url: string }>;
        icons: Array<{ src: string }>;
      };
      const icons = await Promise.all(manifest.icons.map(async icon => {
        const image = await fetch(icon.src);
        return {
          status: image.status,
          type: image.headers.get('content-type'),
          bytes: (await image.arrayBuffer()).byteLength,
        };
      }));
      return {
        manifestStatus: response.status,
        id: manifest.id,
        startUrl: manifest.start_url,
        scope: manifest.scope,
        shortcuts: manifest.shortcuts.map(shortcut => shortcut.url),
        icons,
      };
    });
    expect(cachedAssets.manifestStatus).toBe(200);
    expect(cachedAssets.id).toBe('/');
    expect(cachedAssets.startUrl).toBe('/');
    expect(cachedAssets.scope).toBe('/');
    expect(cachedAssets.shortcuts).toEqual(['/?tab=training', '/?tab=nutrition']);
    expect(cachedAssets.icons).toHaveLength(4);
    for (const icon of cachedAssets.icons) {
      expect(icon.status).toBe(200);
      expect(icon.type).toMatch(/^image\//);
      expect(icon.bytes).toBeGreaterThan(0);
    }

    await page.goto('/?tab=training');
    await expect(page.locator('#view-training')).toBeVisible();
    await expect.poll(() => new URL(page.url()).search).toBe('');
    // History has never been visited in this browser session. Its lazily loaded
    // chunk must still be available from the Service Worker precache offline.
    await page.getByRole('tab', { name: 'Storico' }).click();
    await expect(page.locator('#training-panel-history')).toBeVisible();
    await expect(page.getByText('Storico Allenamenti')).toBeVisible();

    await page.getByRole('tab', { name: 'Sessione' }).click();
    await expect(page.locator('#training-panel-session')).toBeVisible();
  });

  test('a pending PWA update remains dismissible without losing guest data on reload', async ({ page }) => {
    await page.goto('/');
    await continueAsGuestWithLegalConsent(page);
    await expect(page.locator('.guest-banner')).toBeVisible();

    await page.getByRole('button', { name: 'Allenamento', exact: true }).click();
    await page.getByRole('tab', { name: 'Schede', exact: true }).click();
    await page.getByRole('button', { name: 'Crea scheda' }).click();
    await page.getByPlaceholder('Nome scheda').fill('Scheda aggiornamento PWA');
    await page.locator('#routine-creation-form').getByRole('button', { name: 'Salva', exact: true }).click();
    await expect(page.getByText('Scheda aggiornamento PWA', { exact: true })).toBeVisible();

    // This triggers the real prompt listener, not a replacement service worker.
    await page.evaluate(() => window.dispatchEvent(new Event('logbook:pwa-update-waiting')));
    await expect(page.getByText('Nuova versione disponibile')).toBeVisible();

    // A 320px browser viewport verifies actual geometry, not CSS regex matches.
    await page.setViewportSize({ width: 320, height: 640 });
    const positions = await page.evaluate(() => {
      const toast = document.querySelector('.reload-prompt-toast')!.getBoundingClientRect();
      const nav = document.querySelector('.bottom-nav')!.getBoundingClientRect();
      return { toastBottom: toast.bottom, navTop: nav.top, toastLeft: toast.left, toastRight: toast.right };
    });
    expect(positions.toastBottom).toBeLessThanOrEqual(positions.navTop);
    expect(positions.toastLeft).toBeGreaterThanOrEqual(0);
    expect(positions.toastRight).toBeLessThanOrEqual(320);

    // Force a real owner-storage read failure at the reload barrier. Clicking
    // update must keep this JS realm alive and must not erase the saved routine.
    await page.evaluate(() => {
      const get = Storage.prototype.getItem;
      (window as Window & { __restoreOwnerRead?: () => void; __reloadSentinel?: string }).__restoreOwnerRead = () => {
        Storage.prototype.getItem = get;
      };
      (window as Window & { __reloadSentinel?: string }).__reloadSentinel = 'same-realm';
      Storage.prototype.getItem = function(key: string) {
        if (key === 'logbook_is_guest') throw new DOMException('Owner storage blocked', 'SecurityError');
        return get.call(this, key);
      };
    });
    await page.getByRole('button', { name: 'Aggiorna applicazione' }).click();
    await expect(page.locator('.reload-prompt-toast p[role="alert"]')).toBeVisible();
    expect(await page.evaluate(() => (window as Window & { __reloadSentinel?: string }).__reloadSentinel)).toBe('same-realm');
    await expect(page.getByText('Scheda aggiornamento PWA', { exact: true })).toBeVisible();
    await page.evaluate(() => (window as Window & { __restoreOwnerRead?: () => void }).__restoreOwnerRead?.());

    await page.getByRole('button', { name: 'Chiudi notifica' }).click();
    await expect(page.getByText('Nuova versione disponibile')).toHaveCount(0);

    await page.reload();
    await expect(page.locator('.guest-banner')).toBeVisible();
    await page.getByRole('button', { name: 'Allenamento', exact: true }).click();
    await page.getByRole('tab', { name: 'Schede', exact: true }).click();
    await expect(page.getByText('Scheda aggiornamento PWA', { exact: true })).toBeVisible();
  });


  test('a controlling Service Worker passes OAuth and private API navigations to HTTP instead of serving the app shell', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'TheLogBook' })).toBeVisible();
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

    const intercepted: string[] = [];
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/kinde/callback' || path === '/v1/sync/read') {
        intercepted.push(path);
        await route.fulfill({
          status: 200, contentType: 'text/plain',
          body: 'synthetic HTTP navigation: ' + path,
          headers: { 'cache-control': 'no-store' },
        });
        return;
      }
      await route.continue();
    });

    for (const path of ['/api/auth/kinde/callback?code=synthetic&state=synthetic', '/v1/sync/read']) {
      const pathname = new URL(path, page.url()).pathname;
      await page.goto(path);
      await expect(page.locator('body')).toHaveText('synthetic HTTP navigation: ' + pathname);
    }
    expect(intercepted).toEqual(['/api/auth/kinde/callback', '/v1/sync/read']);
  });

});
