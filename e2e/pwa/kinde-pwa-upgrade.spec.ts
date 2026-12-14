import { expect, test, type Page } from '../fixtures';
import { chromium } from '@playwright/test';
import { closeKindeAccountArchive, openKindeAccountArchive, readKindeSealedArchive, withKindeReplicaDevices } from '../account/kindeReplicaFixture';

const preview = process.env.LOGBOOK_TEST_URL;
const next = process.env.LOGBOOK_E2E_NEXT_URL;
const oldBridge = process.env.LOGBOOK_E2E_KINDE_BRIDGE_PREVIOUS;
const newBridge = process.env.LOGBOOK_E2E_KINDE_BRIDGE_NEXT;

async function openKindeWithDeadline(page: Page) {
  await page.evaluate(async () => {
    let timer: number | undefined;
    try {
      await Promise.race([
        window.kindePwaBridge!.open(),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject(new Error('Kinde fitness realm did not open within 20 seconds')), 20_000);
        }),
      ]);
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
    }
  });
}

test('real two-build PWA update protects an interrupted Kinde journal and confirms its exact D1 receipt once', async () => {
  test.setTimeout(120_000);
  if (!preview || !next || !oldBridge || !newBridge) {
    throw new Error('Both real PWA builds and their shared-graph Kinde entries are mandatory');
  }

  // Playwright's context-level ignoreHTTPSErrors applies to the page, but
  // Chromium rejects the synthetic self-signed certificate for SW scripts.
  // This browser is dedicated to the loopback TLS fixture; outside requests
  // remain blocked by its browser context. Production builds are unchanged.
  const browser = await chromium.launch({ args: ['--ignore-certificate-errors'] });
  try {
    await withKindeReplicaDevices(browser, async ({ first, receipts, firstCommitStatuses, allowFirstCommit, switchPwaBuild }) => {
    const pageErrors: string[] = [];
    const browserLog: string[] = [];
    first.on('pageerror', error => pageErrors.push(error.message));
    first.on('console', message => {
      if (message.type() === 'error' || message.text().includes('SW ')) browserLog.push(message.text());
    });
    try {
      await expect.poll(async () => first.evaluate(async () => {
        const registrations = await navigator.serviceWorker.getRegistrations();
        return registrations.some(registration => registration.active?.state === 'activated');
      }), {
        timeout: 12_000,
        message: 'A real service worker must activate on the Kinde synthetic TLS origin',
      }).toBe(true);
    } catch (error) {
      const diagnostics = await first.evaluate(async () => {
        const registrations = await navigator.serviceWorker.getRegistrations();
        let swResponse: unknown;
        try {
          const response = await fetch('/sw.js', { cache: 'no-store' });
          swResponse = { status: response.status, type: response.headers.get('content-type'), bytes: (await response.text()).length };
        } catch (failure) { swResponse = String(failure); }
        let manualRegistrationProbe: unknown;
        try {
          const registration = await navigator.serviceWorker.register('/sw.js');
          manualRegistrationProbe = {
            scope: registration.scope,
            active: registration.active?.state,
            waiting: registration.waiting?.state,
            installing: registration.installing?.state,
          };
          // This is a failure-only diagnostic. It never advances the test.
          await registration.unregister();
        } catch (failure) {
          manualRegistrationProbe = failure instanceof Error
            ? { name: failure.name, message: failure.message }
            : String(failure);
        }
        return {
          manualRegistrationProbe,
          secure: window.isSecureContext,
          registrations: registrations.map(registration => ({
            scope: registration.scope,
            active: registration.active?.state,
            waiting: registration.waiting?.state,
            installing: registration.installing?.state,
          })),
          swResponse,
          documentTitle: document.title,
          rootText: document.querySelector('#root')?.textContent?.slice(0, 250),
          hasUpdateButton: Boolean(document.querySelector('[aria-label="Aggiorna applicazione"]')),
          scripts: Array.from(document.querySelectorAll('script[src]'), script => script.getAttribute('src')).slice(-5),
        };
      });
      throw new Error('Kinde TLS SW registration failed: ' + JSON.stringify({
        diagnostics, pageErrors, browserLog, error: String(error),
      }));
    }
    await first.bringToFront();
    await expect(first.getByRole('navigation', { name: 'Navigazione principale' })).toBeVisible();
    await first.reload();
    await first.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated', null, { timeout: 15_000 });
    expect(pageErrors, 'PWA bootstrap errors before Kinde realm open').toEqual([]);
    const originalController = await first.evaluate(() => navigator.serviceWorker.controller?.scriptURL);
    expect(originalController).toContain('/sw.js');
    const originalAppEntry = await first.evaluate(() => document.querySelector<HTMLScriptElement>(
      'script[type="module"][src^="/assets/"]',
    )?.getAttribute('src'));
    expect(originalAppEntry).toMatch(/^\/assets\/.+\.js$/);

    // The bridge is a separate realm in the same document. Suspend the real
    // diary first, so it cannot compete for the same archive or drain the test
    // journal on the reconnect before the update is installed.
    await expect(first.getByRole('navigation', { name: 'Navigazione principale' })).toBeVisible();
    await closeKindeAccountArchive(first);
    await expect(first.getByRole('button', { name: 'Apri archivio account' })).toBeVisible();
    await first.addScriptTag({ type: 'module', url: new URL(oldBridge, first.url()).href });
    await first.waitForFunction(() => Boolean(window.kindePwaBridge), null, { timeout: 15_000 });
    await openKindeWithDeadline(first);
    const previousVersion = await first.evaluate(() => window.kindePwaBridge!.version);
    expect(previousVersion).not.toContain('-e2e-next');
    expect(await first.evaluate(() => window.kindePwaBridge!.snapshot()?.owner))
      .toBe('user:k_' + 'T'.repeat(43));
    expect(await first.evaluate(() => window.kindePwaBridge!.verifyReload())).toBe(true);
    expect(firstCommitStatuses).toEqual([]);
    // Refuse the delivery after the real IndexedDB commit. No cloud ACK
    // can be manufactured for this already durable online intent.
    expect(await first.evaluate(() => window.kindePwaBridge!.submit({
      type: 'profile.patch', patch: { height: '183' },
    }))).toMatchObject({ kind: 'local-pending', pendingCount: 1 });
    const pending = await readKindeSealedArchive(first);
    expect(pending).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
    expect(receipts()).toBe(0);
    expect(firstCommitStatuses).toEqual([429]);
    allowFirstCommit();

    // Fetch and install an actual replacement Service Worker from a different
    // Vite build on this exact TLS origin; never fake waiting/skipWaiting.
    switchPwaBuild();
    await first.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error('Original service worker missing');
      await registration.update();
    });
    await expect.poll(() => first.evaluate(async () =>
      (await navigator.serviceWorker.getRegistration())?.waiting?.state)).toBe('installed');
    await expect(first.getByRole('button', { name: 'Aggiorna applicazione', exact: true })).toBeVisible();

    await first.evaluate(() => {
      document.documentElement.dataset.kindePwaBuild = 'previous';
      const original = IDBObjectStore.prototype.get;
      const ownerKey = 'logbook:v2:user:k_' + 'T'.repeat(43);
      (window as Window & { restoreKindeRead?: () => void }).restoreKindeRead = () => {
        IDBObjectStore.prototype.get = original;
      };
      IDBObjectStore.prototype.get = function(query: IDBValidKey | IDBKeyRange) {
        if (this.name === 'keyval' && this.transaction.mode === 'readonly' && query === ownerKey) {
          throw new DOMException('Synthetic Kinde IndexedDB read failure', 'UnknownError');
        }
        return original.call(this, query);
      };
    });

    await first.getByRole('button', { name: 'Aggiorna applicazione', exact: true }).click();
    await expect(first.locator('.reload-prompt-toast p[role="alert"]')).toContainText('Synthetic Kinde IndexedDB read failure');
    await expect(first.locator('html')).toHaveAttribute('data-kinde-pwa-build', 'previous');
    expect(await first.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return { waiting: registration?.waiting?.state, active: navigator.serviceWorker.controller === registration?.active };
    })).toEqual({ waiting: 'installed', active: true });
    expect(receipts()).toBe(0);

    await first.evaluate(() => {
      const restore = (window as Window & { restoreKindeRead?: () => void }).restoreKindeRead;
      if (!restore) throw new Error('Missing Kinde IndexedDB fault restoration');
      restore();
    });
    expect(await readKindeSealedArchive(first)).toBe(pending);
    await first.getByRole('button', { name: 'Riprova aggiornamento', exact: true }).click();
    await expect.poll(async () => ({
      oldDocument: await first.locator('html').getAttribute('data-kinde-pwa-build'),
      updateErrors: await first.locator('.reload-prompt-toast p[role="alert"]').allTextContents(),
    })).toEqual({ oldDocument: null, updateErrors: [] });
    await first.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    expect(await first.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toContain('/sw.js');
    const nextAppEntry = await first.evaluate(() => document.querySelector<HTMLScriptElement>(
      'script[type="module"][src^="/assets/"]',
    )?.getAttribute('src'));
    expect(nextAppEntry).toMatch(/^\/assets\/.+\.js$/);
    expect(nextAppEntry).not.toBe(originalAppEntry);

    // The new document must reopen the public diary through readiness and
    // reconcile the exact pending batch once. Then suspend it before inspecting
    // the same persisted state through the next-build bridge.
    await expect(first.getByRole('navigation', { name: 'Navigazione principale' })).toBeVisible();
    await openKindeAccountArchive(first, 'data', 'Biometria');
    await expect(first.getByLabel(/^Altezza/)).toHaveValue('183');
    expect(firstCommitStatuses).toEqual([429, 200]);
    expect(receipts()).toBe(1);
    await closeKindeAccountArchive(first);
    await expect(first.getByRole('button', { name: 'Apri archivio account' })).toBeVisible();
    await first.addScriptTag({ type: 'module', url: new URL(newBridge, first.url()).href });
    await first.waitForFunction(() => Boolean(window.kindePwaBridge));
    expect(await first.evaluate(() => window.kindePwaBridge!.version)).toBe(process.env.LOGBOOK_E2E_NEXT_VERSION);
    await openKindeWithDeadline(first);
    expect(await first.evaluate(() => window.kindePwaBridge!.snapshot()?.data.profile?.height)).toBe('183');
    expect(await readKindeSealedArchive(first)).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
    expect(firstCommitStatuses).toEqual([429, 200]);
    expect(receipts()).toBe(1);

    // A second trusted read is not another write.
    await first.evaluate(async () => { await window.kindePwaBridge!.verifyReload(); });
    expect(receipts()).toBe(1);
    await first.evaluate(() => window.kindePwaBridge!.close());
    }, { pwaBuilds: { previous: preview, next }, initialConsent: true });
  } finally {
    await browser.close();
  }
});

// Deliberate compatibility boundary: the previous public writer produces the
// sealed record with no network. Only the new public diary may drain it.
test('recovers a journal written offline by the previous released account PWA after online-only upgrade', async () => {
  test.setTimeout(120_000);
  const previous = process.env.LOGBOOK_E2E_OFFLINE_RELEASE_URL;
  const previousBridge = process.env.LOGBOOK_E2E_OFFLINE_RELEASE_BRIDGE;
  const previousVersion = process.env.LOGBOOK_E2E_OFFLINE_RELEASE_VERSION;
  if (!previous || !previousBridge || previousVersion !== '2.1035.0' || !next || !newBridge) {
    throw new Error('The exact previous release and current build are mandatory');
  }
  const browser = await chromium.launch({ args: ['--ignore-certificate-errors'] });
  try {
    await withKindeReplicaDevices(browser, async ({ first, receipts, firstCommitStatuses, allowFirstCommit, switchPwaBuild }) => {
      await first.bringToFront();
      const nav = first.getByRole('navigation', { name: 'Navigazione principale' });
      await expect(nav).toBeVisible();
      await expect.poll(() => first.evaluate(async () =>
        (await navigator.serviceWorker.getRegistration())?.active?.state)).toBe('activated');
      await first.reload();
      await first.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
      await expect(nav).toBeVisible();
      await closeKindeAccountArchive(first);
      await first.addScriptTag({ type: 'module', url: new URL(previousBridge, first.url()).href });
      await first.waitForFunction(() => Boolean(window.kindePwaBridge));
      await openKindeWithDeadline(first);
      expect(await first.evaluate(() => window.kindePwaBridge!.version)).toBe(previousVersion);
      await first.context().setOffline(true);
      await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(false);
      expect(await first.evaluate(() => window.kindePwaBridge!.submit({
        type: 'profile.patch', patch: { height: '187' },
      }))).toEqual({ kind: 'local-pending', pendingCount: 1 });
      const pending = await readKindeSealedArchive(first);
      expect(pending).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
      expect(firstCommitStatuses).toEqual([]);
      expect(receipts()).toBe(0);
      expect(await first.evaluate(() => window.kindePwaBridge!.verifyReload())).toBe(true);
      switchPwaBuild();
      await first.context().setOffline(false);
      await first.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        if (!registration) throw new Error('Previous release worker missing');
        await registration.update();
      });
      await expect.poll(() => first.evaluate(async () =>
        (await navigator.serviceWorker.getRegistration())?.waiting?.state)).toBe('installed');
      await expect(first.getByRole('button', { name: 'Aggiorna applicazione', exact: true })).toBeVisible();
      expect(await readKindeSealedArchive(first)).toBe(pending);
      expect(receipts()).toBe(0);
      allowFirstCommit();
      await first.getByRole('button', { name: 'Aggiorna applicazione', exact: true }).click();
      await expect.poll(() => first.evaluate(() => window.kindePwaBridge === undefined)).toBe(true);
      await expect(nav).toBeVisible();
      await openKindeAccountArchive(first, 'data', 'Biometria');
      await expect(first.getByLabel(/^Altezza/)).toHaveValue('187');
      expect(firstCommitStatuses).toEqual([200]);
      expect(receipts()).toBe(1);
      await closeKindeAccountArchive(first);
      await first.addScriptTag({ type: 'module', url: new URL(newBridge, first.url()).href });
      await first.waitForFunction(() => Boolean(window.kindePwaBridge));
      await openKindeWithDeadline(first);
      expect(await first.evaluate(() => window.kindePwaBridge!.version)).toBe(process.env.LOGBOOK_E2E_NEXT_VERSION);
      expect(await first.evaluate(() => window.kindePwaBridge!.snapshot()?.data.profile?.height)).toBe('187');
      const recovered = await readKindeSealedArchive(first);
      await first.context().setOffline(true);
      await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(false);
      await expect(first.evaluate(() => window.kindePwaBridge!.submit({
        type: 'profile.patch', patch: { height: '199' },
      }))).rejects.toThrow();
      expect(await readKindeSealedArchive(first)).toBe(recovered);
      expect(receipts()).toBe(1);
      await first.evaluate(() => window.kindePwaBridge!.close());
      await first.context().setOffline(false);
    }, { pwaBuilds: { previous, next }, initialConsent: true });
  } finally { await browser.close(); }
});
