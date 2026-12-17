import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '../fixtures';
import { withKindeHostedPwa } from './kindeHostedFixture';
import { openKindeAccountArchive, readKindeSealedArchive } from './kindeReplicaFixture';

async function signIn(page: Page, prepareRenewedDevice = false) {
    await page.getByRole('button', { name: 'Accedi al tuo account' }).click();
    await expect.poll(async () =>
        await page.getByText('Identità e consenso verificati.', { exact: true }).isVisible()
        || await page.getByRole('button', { name: 'Conferma consenso' }).isVisible()
        || await page.getByRole('navigation', { name: 'Navigazione principale' }).isVisible()
        || (prepareRenewedDevice && await page.getByRole('region', { name: 'Preparazione nuovo archivio' }).isVisible())
    ).toBe(true);
    const cookies = await page.context().cookies(page.url());
    expect(cookies.find(cookie => cookie.name === '__Host-logbook_session')).toMatchObject({
        httpOnly: true, secure: true, sameSite: 'Lax',
    });
}

async function signOutFromArchive(page: Page) {
    await page.getByRole('navigation', { name: 'Navigazione principale' })
        .getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('button', { name: 'Apri impostazioni' }).click();
    await page.getByRole('button', { name: /Account e accesso/ }).click();
    const account = page.getByRole('region', { name: 'Account e accesso', exact: true });
    const registry = account.getByRole('region', { name: 'Registro repliche account' });
    const recovery = registry.getByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' });
    const advanced = registry.locator('summary').filter({ hasText: 'Altre opzioni di recupero' });
    await expect(recovery).not.toBeVisible();
    await advanced.click();
    await expect(recovery).toBeVisible();
    await advanced.click();
    await expect(account.getByRole('region', { name: 'Zona pericolosa' })).toBeVisible();
    await account.getByRole('button', { name: 'Esci' }).click();
    await expect(page.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
}

test('the PWA account uses Kinde OAuth, requires consent and syncs verified fitness data to a second browser', async ({ browser, browserName }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, second, sessions, tokenExchanges, receipts, activityMarkers, oauthStatuses, setSubject, holdNextForegroundAccess }) => {
        await expect(first.getByRole('heading', { name: 'TheLogBook', level: 1 })).toBeVisible();
        await expect(first.getByRole('button', { name: /Continua senza account/ })).toBeVisible();
        expect(sessions()).toBe(0);
        await first.goto(new URL('/?tab=training', first.url()).href);
        await signIn(first);
        // Observe the responses at the gateway. WebKit's navigation
        // instrumentation can omit the initial 303 while following it.
        const exchange = [{ route: 'start', status: 303 }, { route: 'callback', status: 303 }];
        expect(oauthStatuses).toEqual(exchange);
        expect(tokenExchanges()).toBe(1);
        expect(sessions()).toBe(1);
        // Login/automatic readiness are not foreground activity. The first
        // genuine interaction must reach the configured public writer.
        expect(activityMarkers()).toBe(0);
        await first.bringToFront();

        const confirm = first.getByRole('button', { name: 'Conferma consenso' });
        await expect(confirm).toBeDisabled();
        await expect(first.getByRole('button', { name: 'Apri archivio account' })).toHaveCount(0);
        // Programmatic focus/scroll and synthetic input do not attest a visit.
        const adult = first.getByRole('checkbox', { name: /almeno 18 anni/ });
        await adult.focus();
        const syntheticCalls = await first.locator('#auth-kinde-entry').evaluate(entry => {
            const original = window.fetch;
            let calls = 0;
            window.fetch = (...args) => {
                if (args[0] === '/v1/account/activity') calls += 1;
                return original(...args);
            };
            try {
                entry.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                entry.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
                entry.dispatchEvent(new WheelEvent('wheel', { deltaY: 20, bubbles: true }));
                entry.dispatchEvent(new Event('touchmove', { bubbles: true }));
                entry.dispatchEvent(new Event('scroll', { bubbles: true }));
                return calls;
            } finally { window.fetch = original; }
        });
        expect(syntheticCalls).toBe(0);
        expect(activityMarkers()).toBe(0);
        const activity = first.waitForResponse(response => new URL(response.url()).pathname === '/v1/account/activity');
        // Tab is genuine keyboard navigation and does not synthesize a click.
        await first.keyboard.press('Tab');
        const observation = await activity;
        expect(observation.status()).toBe(200);
        expect(await observation.json()).toEqual({ outcome: 'recorded' });
        expect(activityMarkers()).toBe(1);
        await adult.check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await confirm.click();
        // The original shortcut survives hosted login and consent, but grants no access itself.
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('button', { name: 'Allenamento' })).toHaveAttribute('aria-current', 'page');
        await expect(first.getByRole('tab', { name: 'Sessione', selected: true })).toBeVisible();
        await expect.poll(() => new URL(first.url()).searchParams.has('tab')).toBe(false);
        await expect(first.getByRole('button', { name: 'Apri archivio account' })).toHaveCount(0);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await first.getByLabel(/^Altezza/).fill('184');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('184');
        await first.getByLabel(/^Altezza/).fill('185');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(2);
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('185');

        await signIn(second);
        await expect(second.getByRole('navigation', { name: 'Navigazione principale' })).toBeVisible();
        expect(oauthStatuses).toEqual([...exchange, ...exchange]);
        expect(tokenExchanges()).toBe(2);
        expect(sessions()).toBe(2);
        await first.bringToFront();
        await first.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(first.getByText('La sessione è terminata. Accedi nuovamente per continuare.')).toBeVisible();
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' })).toHaveCount(0);
        await second.bringToFront();
        await expect(second.getByRole('button', { name: 'Conferma consenso' })).toHaveCount(0);
        // Exercise the real public App shortcut, not the isolated panel fixture.
        await second.goto(new URL('/?tab=nutrition', second.url()).href);
        const nav = second.getByRole('navigation', { name: 'Navigazione principale' });
        await expect(nav.getByRole('button', { name: 'Nutrizione' })).toHaveAttribute('aria-current', 'page');
        await expect(second.getByRole('tab', { name: 'Pasti', selected: true })).toBeVisible();
        await expect.poll(() => new URL(second.url()).searchParams.has('tab')).toBe(false);
        if (browserName === 'chromium') await second.getByRole('tab', { name: 'Pasti' }).hover();
        const diaryActivity = second.waitForResponse(response => new URL(response.url()).pathname === '/v1/account/activity');
        if (browserName === 'chromium') await second.mouse.wheel(0, 100);
        else await second.getByRole('tab', { name: 'Alimenti' }).click();
        const diaryObservation = await diaryActivity;
        expect(diaryObservation.status()).toBe(200);
        expect(await diaryObservation.json()).toEqual({ outcome: 'observed' });
        expect(activityMarkers()).toBe(1);
        if (browserName === 'chromium') await second.getByRole('tab', { name: 'Alimenti' }).click();
        // A genuine BFCache invalidation must still use the original blocking
        // loader while the fresh trusted proof is pending.
        const probe = holdNextForegroundAccess();
        try {
            await second.evaluate(() => {
                window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
                window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
            });
            await expect.poll(probe.observed).toBe(true);
            const loading = second.getByRole('status', { name: 'Caricamento del diario' });
            await expect(loading).toBeVisible();
            const mascot = loading.locator('img.brand-loading-screen__mascot');
            await expect(mascot).toBeVisible();
            await expect.poll(() => mascot.evaluate(image =>
                (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0,
            )).toBe(true);
            await expect(loading.locator('.brand-loading-screen__spinner')).toBeVisible();
            await expect(loading).toHaveCSS('position', 'fixed');
            await expect(second.locator('#auth-overlay')).toHaveCSS('position', 'static');
            await expect(second.getByRole('heading', { name: 'Il tuo account' })).not.toBeVisible();
            await expect(nav).toHaveCount(0);
        } finally { probe.release(); }
        await expect(nav.getByRole('button', { name: 'Nutrizione' })).toHaveAttribute('aria-current', 'page');
        await expect(second.getByRole('tab', { name: 'Alimenti', selected: true })).toBeVisible();
        expect(tokenExchanges()).toBe(2);
        // The second foreground pass must use the already authenticated,
        // unchanged replica frontier rather than rescan every document.
        const reentryPaths: string[] = [];
        const record = (request: import('@playwright/test').Request) => reentryPaths.push(new URL(request.url()).pathname);
        second.on('request', record);
        const reentry = holdNextForegroundAccess();
        const retainedNavigation = await nav.elementHandle();
        let proofs = 0;
        const completed = second.waitForResponse(response =>
            new URL(response.url()).pathname === '/v1/consent/status' && ++proofs === 3);
        try {
            await second.evaluate(() => window.dispatchEvent(new Event('focus')));
            await expect.poll(reentry.observed).toBe(true);
            await expect(nav).toBeVisible();
            await expect(second.getByRole('status', { name: 'Caricamento del diario' })).toHaveCount(0);
            await expect(second.getByRole('tab', { name: 'Alimenti', selected: true })).toBeVisible();
        } finally { reentry.release(); }
        expect((await completed).status()).toBe(200);
        expect(await retainedNavigation!.evaluate(element => element.isConnected)).toBe(true);
        await expect(nav.getByRole('button', { name: 'Nutrizione' })).toHaveAttribute('aria-current', 'page');
        second.off('request', record);
        expect(reentryPaths).toContain('/v1/sync/control');
        expect(reentryPaths).toContain('/v1/cloud-key/sync');
        expect(reentryPaths).not.toContain('/v1/sync/scan');
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await expect(second.getByLabel(/^Altezza/)).toHaveValue('185');
        expect(receipts()).toBe(2);

        // The same browser now switches to another Kinde owner. Neither its
        // previous vault nor its first consent is permission for this owner.
        await signOutFromArchive(second);
        setSubject('kp_synthetic_second_user_20261202');
        await signIn(second);
        const otherConsent = second.getByRole('button', { name: 'Conferma consenso' });
        await expect(otherConsent).toBeDisabled();
        await second.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await second.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await second.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await otherConsent.click();
        await expect(second.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await expect(second.getByLabel(/^Altezza/)).not.toHaveValue('185');
        expect(receipts()).toBe(2);
        await second.getByLabel(/^Altezza/).fill('176');
        await second.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(3);

        // Returning to A must recover A's own ciphertext, not B's latest
        // profile, even though A and B have used the same browser origin.
        await signOutFromArchive(second);
        setSubject('kp_synthetic_user_20261114');
        await signIn(second);
        await expect(second.getByRole('button', { name: 'Conferma consenso' })).toHaveCount(0);
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await expect(second.getByLabel(/^Altezza/)).toHaveValue('185');
        expect(receipts()).toBe(3);
        expect(tokenExchanges()).toBe(4);
    }, { authGateBudget: 60 });
});

test('a late successful logout response does not erase a replacement login in the same browser', async ({ browser }) => {
    test.setTimeout(60_000);
    await withKindeHostedPwa(browser, async ({ first, holdNextLogoutReply, sessions }) => {
        await signIn(first);
        const original = (await first.context().cookies(first.url())).find(c => c.name === '__Host-logbook_session')?.value;
        expect(original).toBeTruthy();
        const probe = holdNextLogoutReply();
        const logout = first.evaluate(async () => {
            const csrf = document.cookie.split('; ').find(c => c.startsWith('__Host-logbook_csrf='))?.split('=')[1];
            if (!csrf) throw new Error('Missing synthetic CSRF witness');
            return (await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin',
                headers: { 'X-CSRF-Token': csrf }, cache: 'no-store' })).status;
        });
        // Observe the response promise even if an earlier assertion fails.
        void logout.catch(() => {});
        try {
            await expect.poll(probe.observed).toBe(true);
            const replacement = await first.context().newPage();
            await replacement.goto(new URL('/', first.url()).href);
            await signIn(replacement);
            expect(sessions()).toBe(2);
            const before = (await replacement.context().cookies(replacement.url())).filter(c =>
                c.name === '__Host-logbook_session' || c.name === '__Host-logbook_csrf');
            expect(before).toHaveLength(2);
            expect(before.find(c => c.name === '__Host-logbook_session')?.value).not.toBe(original);
            probe.release();
            expect(await logout).toBe(200);
            const after = (await replacement.context().cookies(replacement.url())).filter(c =>
                c.name === '__Host-logbook_session' || c.name === '__Host-logbook_csrf');
            expect(after).toEqual(before);
            expect(await replacement.evaluate(async () => (await fetch('/api/auth/session', {
                method: 'POST', credentials: 'same-origin', cache: 'no-store',
            })).status)).toBe(200);
        } finally { probe.release(); await logout.catch(() => {}); }
    });
});

test('suspends public account editing on disconnect and recovers the interrupted intent only after same-owner login', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts, tokenExchanges, holdNextForegroundAccess }) => {
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        const nav = first.getByRole('navigation', { name: 'Navigazione principale' });
        await first.getByLabel(/^Altezza/).fill('184');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('184');

        // A network event alone must not restore the previous edit permit.
        await first.context().setOffline(true);
        await expect.poll(() => first.evaluate(() => navigator.onLine)).toBe(false);
        await expect(nav).toHaveCount(0);
        await expect(first.getByLabel(/^Altezza/)).toHaveCount(0);
        await expect(first.getByText('In attesa della connessione…')).toBeVisible();
        const reconnect = holdNextForegroundAccess();
        try {
            await first.context().setOffline(false);
            await expect.poll(reconnect.observed).toBe(true);
            await expect(nav).toHaveCount(0);
            await expect(first.getByRole('button', { name: 'Accedi al tuo account' })).toHaveCount(0);
        } finally { reconnect.release(); }
        await expect(nav).toBeVisible();
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('184');
        expect(tokenExchanges()).toBe(1);
        expect(receipts()).toBe(1);

        // A live browser network indicator does not prove that the backend
        // is reachable. Interrupt only the commit, after the real journal.
        await first.route('**/v1/sync/commit', route => route.abort('failed'));
        await first.getByLabel(/^Altezza/).fill('185');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect(first.getByText('Modifiche salvate sul dispositivo. Conferma cloud in attesa.')).toBeVisible();
        expect(await first.evaluate(() => navigator.onLine)).toBe(true);
        expect(receipts()).toBe(1);
        await expect(nav).toHaveCount(0);
        const owner = await first.evaluate(() => {
            const suffix = ':secure-vault-control';
            const key = Object.keys(localStorage).find(key => key.startsWith('logbook:v2:user:k_') && key.endsWith(suffix));
            return key?.slice('logbook:v2:'.length, -suffix.length);
        });
        if (!owner) throw new Error('Missing local vault owner');
        const pending = await readKindeSealedArchive(first, owner);
        expect(pending).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
        await first.context().setOffline(true);
        await signIn(second);
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await expect(second.getByLabel(/^Altezza/)).toHaveValue('184');
        expect(receipts()).toBe(1);
        await first.unroute('**/v1/sync/commit');
        await first.bringToFront();
        await first.context().setOffline(false);
        await expect(first.getByText('La sessione è terminata. Accedi nuovamente per continuare.')).toBeVisible();
        await expect(nav).toHaveCount(0);
        expect(await readKindeSealedArchive(first, owner)).toBe(pending);
        expect(receipts()).toBe(1);

        await signIn(first);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('185');
        await expect.poll(receipts).toBe(2);
        expect(tokenExchanges()).toBe(3);
        await first.reload();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('185');
        expect(receipts()).toBe(2);
    });
});

test('starts and completes a workout from the styled account PWA', async ({ browser }) => {
    test.setTimeout(60_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'training', 'Sessione');
        await expect(first.locator('#app-container')).toBeVisible();
        await expect(first.locator('#auth-overlay')).toHaveCSS('position', 'static');
        expect(await first.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        const workout = first.getByRole('region', { name: 'Allenamento account', exact: true });
        await expect(workout.getByRole('button', { name: 'Allenamento libero', exact: true })).toBeVisible();
        await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
        await workout.getByRole('button', { name: 'Energia: 4 su 5' }).click();
        await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
        await expect.poll(receipts).toBe(1);
        await workout.getByRole('button', { name: 'Termina allenamento', exact: true }).click();
        await workout.getByRole('button', { name: 'Umore: 4 su 5' }).click();
        await workout.getByRole('button', { name: 'Salva e termina', exact: true }).click();
        await expect.poll(receipts).toBe(2);
        const report = workout.getByRole('dialog');
        await expect(report.getByText('Allenamento completato', { exact: true })).toBeVisible();
        await report.getByRole('button', { name: 'Chiudi e torna alla Home' }).click();
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
        await openKindeAccountArchive(first, 'training', 'Sessione');
        await expect(workout.getByRole('button', { name: 'Allenamento libero', exact: true })).toBeVisible();

        await signIn(second);
        await openKindeAccountArchive(second, 'training', 'Storico');
        await expect(second.getByText('1 sessione registrata', { exact: true })).toBeVisible();
        expect(receipts()).toBe(2);
    });
});

test('downloads and restores a Kinde account backup from Settings across two profiles', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await first.getByLabel(/^Altezza/).fill('184');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);

        // Reopen against the confirmed checkpoint before asking the UI to prepare a backup.
        await first.reload();
        await openKindeAccountArchive(first, 'home');
        await first.getByRole('button', { name: 'Apri impostazioni' }).click();
        await first.getByRole('button', { name: /Dati e backup/ }).click();
        await expect(first.getByRole('region', { name: 'Backup personale', exact: true })).toBeVisible();
        await first.getByRole('button', { name: 'Prepara backup JSON' }).click();
        const downloadLink = first.getByRole('link', { name: 'Scarica backup JSON' });
        await expect(downloadLink).toBeVisible();
        const [download] = await Promise.all([first.waitForEvent('download'), downloadLink.click()]);
        const backup = await readFile(await download.path());
        expect(JSON.parse(backup.toString('utf8'))).toMatchObject({
            format: 'logbook-backup', version: 3, type: 'backup',
            coverage: { scope: 'cloud-and-device' }, userData: { profile: { height: '184' } },
        });
        expect(receipts()).toBe(1);

        await signIn(second);
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await expect(second.getByLabel(/^Altezza/)).toHaveValue('184');
        await second.getByLabel(/^Altezza/).fill('181');
        await second.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(2);

        // A separate browser login has superseded the first credential.
        // Restore only after a new OAuth login, with the original backup file.
        await first.reload();
        await expect(first.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
        await signIn(first);
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' })).toBeVisible();
        await openKindeAccountArchive(first, 'home');
        await first.getByRole('button', { name: 'Apri impostazioni' }).click();
        await first.getByRole('button', { name: /Dati e backup/ }).click();
        const restore = first.getByRole('button', { name: 'Avvia ripristino' });
        await first.getByLabel('File backup JSON').setInputFiles({
            name: download.suggestedFilename(), mimeType: 'application/json', buffer: backup,
        });
        await expect(restore).toBeDisabled();
        await first.getByRole('checkbox', { name: /Confermo di voler ripristinare/ }).check();
        await restore.click();
        const preview = first.getByRole('alertdialog', { name: 'Anteprima ripristino' });
        await expect(preview).toBeVisible();
        expect(receipts()).toBe(2);
        await preview.getByRole('button', { name: 'Conferma', exact: true }).click();
        await expect(first.getByText('Ripristino confermato dal server e journal locale senza operazioni in attesa.')).toBeVisible();
        await expect.poll(receipts).toBe(3);

        await second.reload();
        await expect(second.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
        await signIn(second);
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await expect(second.getByLabel(/^Altezza/)).toHaveValue('184');
        expect(receipts()).toBe(3);
    });
});

for (const onlineAccount of [false, true]) test(
    onlineAccount ? 'P4 erases the prior health generation and saves again through a renewed consent'
        : 'finishes terminal health erasure through the PWA on only the device that confirms',
    async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts, finishHealthErasure, activeReplicaCount }) => {
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await first.getByLabel(/^Altezza/).fill('184');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);

        await signIn(second);
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await expect(second.getByLabel(/^Altezza/)).toHaveValue('184');

        const owner = await first.evaluate(() => {
            const prefix = 'logbook:v2:';
            const suffix = ':secure-vault-control';
            const key = Object.keys(localStorage).find(key => key.startsWith(prefix + 'user:k_') && key.endsWith(suffix));
            return key?.slice(prefix.length, -suffix.length);
        });
        expect(owner).toMatch(/^user:k_[A-Za-z0-9_-]{43}$/);
        if (!owner) throw new Error('Missing local vault owner');
        const retainedArchive = await readKindeSealedArchive(first, owner);
        const secondArchive = await readKindeSealedArchive(second, owner);
        expect(retainedArchive).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
        expect(secondArchive).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));

        await first.reload();
        await signIn(first);
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' })).toBeVisible();
        await first.getByRole('navigation', { name: 'Navigazione principale' })
            .getByRole('button', { name: 'Home', exact: true }).click();
        await first.getByRole('button', { name: 'Apri impostazioni' }).click();
        await first.getByRole('button', { name: /Privacy/ }).click();
        // A newly authenticated realm can reseal the authoritative P4 view.
        // Freeze the ciphertext at the withdrawal boundary itself.
        const beforeWithdrawal = await readKindeSealedArchive(first, owner);
        expect(beforeWithdrawal).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
        await first.getByRole('checkbox', { name: /Confermo di voler revocare il consenso/ }).check();
        await first.getByRole('button', { name: 'Revoca consenso e avvia cancellazione' }).click();
        await expect(first.getByText('Le funzioni fitness sono sospese.', { exact: false })).toBeVisible();

        const cleanup = (page: Page) => page.getByRole('button', {
            name: 'Rimuovi i dati sanitari da questo dispositivo', exact: true,
        });
        await expect(cleanup(first)).toHaveCount(0);
        expect(await readKindeSealedArchive(first, owner)).toBe(beforeWithdrawal);

        const rights = first.getByRole('region', { name: 'Accesso ai dati cloud dopo la revoca' });
        if (onlineAccount) {
            await rights.getByRole('button', { name: 'Verifica dati cloud ancora disponibili' }).click();
            const link = rights.getByRole('link', { name: 'Scarica documenti cloud disponibili' });
            await expect(link).toBeVisible();
            const [download] = await Promise.all([first.waitForEvent('download'), link.click()]);
            const exported = JSON.parse(await readFile(await download.path(), 'utf8'));
            expect(exported).toMatchObject({
                format: 'thelogbook-cloud-rights-export',
                type: 'rights-only',
                owner,
                coverage: { includesDeviceData: false, includesPendingJournal: false,
                    includesDeviceDrafts: false, restorableBackup: false },
                documents: [{ path: '', business: { profile: { height: '184' } },
                    sync: { protocolVersion: 4, consentRevision: 1 } }],
            });
            expect(receipts()).toBe(1);
            expect(await readKindeSealedArchive(first, owner)).toBe(beforeWithdrawal);
        }

        await finishHealthErasure();
        if (onlineAccount) {
            await first.reload();
            await expect(first.getByRole('region', { name: 'Nuovo consenso sanitario' })).toBeVisible();
            await expect(rights).toHaveCount(0);
        }
        for (const [page, theme, viewport] of [
            [first, 'dark', { width: 1280, height: 800 }],
            [second, 'light', { width: 390, height: 844 }],
        ] as const) {
            await page.setViewportSize(viewport);
            await page.emulateMedia({ colorScheme: theme });
            await page.reload();
            if (page === second) await signIn(second);
            await expect(page.locator('html')).toHaveCSS('color-scheme', theme);
            await expect(cleanup(page)).toBeVisible();
            await cleanup(page).scrollIntoViewIfNeeded();
            await expect(cleanup(page)).toBeInViewport({ ratio: 1 });
            await cleanup(page).click({ trial: true });
        }
        expect(await readKindeSealedArchive(second, owner)).toBe(secondArchive);

        await cleanup(second).click();
        await expect(second.getByRole('status').filter({
            hasText: 'I dati sanitari di questo account sono stati rimossi dal dispositivo.',
        })).toBeVisible();
        expect(await readKindeSealedArchive(second, owner)).toBeUndefined();
        expect(await readKindeSealedArchive(first, owner)).toBe(beforeWithdrawal);
        const marker = `logbook:v2:${owner}:health-consent-withdrawal`;
        expect(await second.evaluate(key => localStorage.getItem(key), marker)).toBe('withdrawn');
        await expect(second.getByRole('button', { name: 'Apri archivio account' })).toHaveCount(0);
        if (!onlineAccount) return;

        expect(receipts()).toBe(0);
        const renewed = second.getByRole('region', { name: 'Nuovo consenso sanitario' });
        await renewed.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await renewed.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await renewed.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await renewed.getByRole('button', { name: 'Conferma consenso' }).click();
        await expect(second.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
        await signIn(second, true);
        const prepare = second.getByRole('region', { name: 'Preparazione nuovo archivio' });
        await prepare.getByRole('checkbox', { name: /Confermo la rimozione dei dati sanitari locali precedenti/ }).check();
        await prepare.getByRole('button', { name: 'Prepara nuovo archivio' }).click();
        await openKindeAccountArchive(second, 'data', 'Biometria');
        const height = second.getByLabel(/^Altezza/);
        await expect(height).toHaveValue('');
        await height.fill('191');
        await second.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);
        await expect(height).toHaveValue('191');
        expect(activeReplicaCount()).toBe(0);
        expect(await readKindeSealedArchive(first, owner)).toBe(beforeWithdrawal);
    }, { onlineAccount });
});

for (const onlineAccount of [false, true]) test(
    onlineAccount ? 'P4 transfers the encrypted guest archive once and preserves the original device copy'
        : 'moves a real guest archive to a newly registered Kinde account only after explicit confirmation',
    async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, second, sessions, receipts, oauthStatuses, activeReplicaCount }) => {
        await test.step('Open, write and reload the guest vault', async () => {
            await first.bringToFront();
            await first.getByRole('button', { name: 'Continua senza account' }).click();
            await expect(first.getByText('Aggiornamento Termini e Privacy')).toBeVisible();
            for (const box of await first.locator('input[type="checkbox"]').all()) await box.check();
            await first.getByRole('button', { name: 'Accetta e Continua' }).click();
            const guest = first.locator('.guest-banner');
            await expect(guest).toBeVisible();
            await first.getByRole('button', { name: 'Dati e statistiche', exact: true }).click();
            await first.getByRole('tab', { name: 'Biometria', exact: true }).click();
            const guestBefore = await readKindeSealedArchive(first, 'guest');
            await first.locator('#biometry-height').fill('181');
            await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
            await expect.poll(() => readKindeSealedArchive(first, 'guest')).not.toBe(guestBefore);
            await first.reload();
            await first.getByRole('button', { name: 'Dati e statistiche', exact: true }).click();
            await first.getByRole('tab', { name: 'Biometria', exact: true }).click();
            await expect(first.locator('#biometry-height')).toHaveValue('181');
            expect(sessions()).toBe(0);
            expect(receipts()).toBe(0);
        });

        await test.step('Register and wait for the hosted OAuth callback', async () => {
            const guest = first.locator('.guest-banner');
            await guest.getByRole('button', { name: 'Accedi', exact: true }).click();
            const transition = first.getByRole('dialog', { name: 'Crea il tuo account' });
            await expect(transition.getByRole('button', { name: 'Crea un account' })).toBeDisabled();
            await transition.getByRole('button', { name: 'Torna alla modalità locale' }).click();
            await first.getByRole('button', { name: 'Home', exact: true }).click();
            await first.getByRole('button', { name: 'Apri impostazioni' }).click();
            await first.locator('.settings-menu').getByRole('button', { name: /Account e accesso/ }).click();
            await first.getByRole('button', { name: 'Passa a un account' }).click();
            await transition.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
            await transition.getByRole('button', { name: 'Crea un account', exact: true }).click();
            await expect.poll(() => oauthStatuses.find(event => event.route === 'register')?.status,
                { message: 'guest registration start in the first-party worker', timeout: 10_000 }).toBe(200);
            await expect.poll(() => oauthStatuses.find(event => event.route === 'callback')?.status,
                { message: 'hosted guest OAuth callback in the first-party worker', timeout: 10_000 }).toBe(303);
            await expect.poll(sessions).toBe(1);
            await transition.getByRole('button', { name: 'Verifica l’accesso all’account' }).click();
        });

        await test.step('Accept account consent and pivot from the encrypted guest copy', async () => {
            const transition = first.getByRole('dialog', { name: 'Crea il tuo account' });
            const confirmConsent = transition.getByRole('button', { name: 'Conferma consenso' });
            await expect(confirmConsent).toBeDisabled();
            await transition.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
            await transition.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
            await transition.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
            await confirmConsent.click();
            await transition.getByRole('button', { name: 'Prepara copia cifrata per il nuovo account' }).click();
            await transition.getByRole('button', { name: 'Verifica le due copie cifrate' }).click();
            await transition.getByRole('button', { name: 'Passa all’account conservando i dati ospite' }).click();
        });

        await test.step('Confirm D1 transfer and verify both profiles', async () => {
            const progress = first.getByRole('region', { name: 'Recupero trasferimento ospite' });
            await expect(progress).toBeVisible();
            await expect(first.getByRole('button', { name: 'Apri archivio account' })).toHaveCount(0);
            expect(sessions()).toBe(1);
            expect(receipts()).toBe(0);
            const guestArchive = await readKindeSealedArchive(first, 'guest');
            await progress.getByRole('button', { name: 'Riprendi il trasferimento' }).click();
            // The import's receipt and its finalization precede the ordinary
            // automatic archive readiness. Do not retry the transfer or click
            // a manual recovery button to hide an automatic-entry failure.
            await expect(first.getByRole('navigation', { name: 'Navigazione principale' })).toBeVisible({ timeout: 30_000 });
            await expect(first.getByRole('button', { name: 'Apri archivio account' })).toHaveCount(0);
            await openKindeAccountArchive(first, 'data', 'Biometria');
            await expect(first.getByLabel(/^Altezza/)).toHaveValue('181');
            expect(await readKindeSealedArchive(first, 'guest')).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
            if (onlineAccount) {
                expect(await readKindeSealedArchive(first, 'guest')).toBe(guestArchive);
                expect(activeReplicaCount()).toBe(0);
            }
            expect(receipts()).toBe(1);

            await signIn(second);
            await openKindeAccountArchive(second, 'data', 'Biometria');
            await expect(second.getByLabel(/^Altezza/)).toHaveValue('181');
            expect(receipts()).toBe(1);
        });

    }, { guestTransfer: true, onlineAccount });
});

test('the public login handles a full owner registry, confirms retirement, and opens Home on the new browser', async ({ browser }) => {
    test.setTimeout(150_000);
    await withKindeHostedPwa(browser, async ({ first, second, additionalDevice, activeReplicaCount, receipts, setSubject }) => {
        const nav = (page: Page) => page.getByRole('navigation', { name: 'Navigazione principale' });
        const accept = async (page: Page) => {
            await page.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
            await page.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
            await page.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
            await page.getByRole('button', { name: 'Conferma consenso' }).click();
        };
        await signIn(first);
        await accept(first);
        await expect(nav(first)).toBeVisible({ timeout: 30_000 });
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await first.getByLabel(/^Altezza/).fill('184');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);
        for (let count = 2; count <= 5; count++) {
            const device = count === 2 ? second : await additionalDevice();
            await signIn(device);
            await expect(nav(device)).toBeVisible({ timeout: 30_000 });
            expect(activeReplicaCount()).toBe(count);
        }
        const sixth = await additionalDevice();
        let claimRequests = 0;
        sixth.on('request', request => {
            if (new URL(request.url()).pathname === '/v1/sync/replica/claim') claimRequests += 1;
        });
        await signIn(sixth);
        await expect(sixth.getByText(/limite di cinque registrazioni/)).toBeVisible({ timeout: 30_000 });
        const registry = sixth.getByRole('region', { name: 'Registro repliche account' });
        await expect(registry.getByText('5 registrazioni attive')).toBeVisible({ timeout: 30_000 });
        const originalClaims = claimRequests;
        expect(originalClaims).toBeGreaterThan(0);
        // Returning to the window invalidates the session generation. Read
        // the registry again, but never replay the capacity-denied claim.
        await Promise.all([
            sixth.waitForResponse(response => new URL(response.url()).pathname === '/v1/sync/control' && response.ok()),
            sixth.evaluate(() => window.dispatchEvent(new Event('focus'))),
        ]);
        await expect(registry.getByText('5 registrazioni attive')).toBeVisible({ timeout: 30_000 });
        await expect(sixth.getByRole('button', { name: 'Apri archivio account' })).toHaveCount(0);
        await expect(registry.getByText('Altre opzioni di recupero')).toBeVisible();
        await expect(registry.getByRole('button', { name: 'Esamina una richiesta da annullare' })).not.toBeVisible();
        await registry.getByRole('heading', { name: 'Registrazioni di sincronizzazione' }).click();
        await expect(registry.getByText('5 registrazioni attive')).toBeVisible();
        expect(claimRequests).toBe(originalClaims);
        await expect(nav(sixth)).toHaveCount(0);
        expect(activeReplicaCount()).toBe(5);

        // A full registry must never reserve slots for a different account.
        setSubject('kp_synthetic_capacity_other_owner');
        const other = await additionalDevice();
        await signIn(other);
        await accept(other);
        await expect(nav(other).getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page', { timeout: 30_000 });
        expect(activeReplicaCount()).toBe(6);

        await registry.getByRole('button', { name: 'Rimuovi registrazione s04' }).click();
        const confirm = registry.getByRole('button', { name: 'Conferma rimozione s04' });
        await expect(confirm).toBeDisabled();
        expect(activeReplicaCount()).toBe(6);
        await registry.getByRole('checkbox', { name: /Confermo di voler rimuovere/ }).check();
        expect(claimRequests).toBe(originalClaims);
        await confirm.click();
        // The verified retirement must trigger the same guarded entry without
        // another click. The independent DB count and readback below prove
        // that this is a real registration, not a bypass of archive readiness.
        await expect(nav(sixth).getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page', { timeout: 60_000 });
        expect(activeReplicaCount()).toBe(6);
        await openKindeAccountArchive(sixth, 'data', 'Biometria');
        await expect(sixth.getByLabel(/^Altezza/)).toHaveValue('184');
        expect(receipts()).toBe(1);
    });
});

// Exercise the real App across owner-keyed remounts, with only synthetic local data.
test('a guest launch shortcut is consumed before exiting guest and starting ordinary account login', async ({ browser }) => {
    test.setTimeout(60_000);
    await withKindeHostedPwa(browser, async ({ first, sessions }) => {
        await first.goto(new URL('/?tab=nutrition', first.url()).href);
        await first.getByRole('button', { name: 'Continua senza account' }).click();
        await expect(first.getByText('Aggiornamento Termini e Privacy')).toBeVisible();
        for (const box of await first.locator('input[type="checkbox"]').all()) await box.check();
        await first.getByRole('button', { name: 'Accetta e Continua' }).click();
        const guest = first.locator('.guest-banner');
        await expect(guest).toBeVisible();
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' })
            .getByRole('button', { name: 'Nutrizione' })).toHaveAttribute('aria-current', 'page');
        await guest.getByRole('button', { name: 'Esci', exact: true }).click();
        await first.getByRole('button', { name: 'Conferma', exact: true }).click();
        await expect(first.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
        expect(sessions()).toBe(0);
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' })
            .getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
        expect(sessions()).toBe(1);
    }, { guestTransfer: true });
});

// A real storage event from a second same-origin page, not dispatchEvent
// on the account tab. The writer has no application controller or vault.
test('cross-tab appearance keeps the diary; trusted re-entry restores navigation and durable workout', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, holdNextForegroundAccess, receipts }) => {
        const writer = await first.context().newPage();
        try {
            await writer.goto(new URL('/appearance.css', first.url()).href);
            await first.bringToFront();
            await signIn(first);
            await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
            await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
            await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
            await first.getByRole('button', { name: 'Conferma consenso' }).click();
            const nav = first.getByRole('navigation', { name: 'Navigazione principale' });
            await nav.getByRole('button', { name: 'Nutrizione' }).click();
            await first.getByRole('tab', { name: 'Alimenti' }).click();
            const initial = await nav.elementHandle();
            const changed = await first.evaluate(() => document.documentElement.dataset.themePreference === 'dark' ? 'light' : 'dark');
            const paths: string[] = [];
            const record = (request: import('@playwright/test').Request) => paths.push(new URL(request.url()).pathname);
            first.on('request', record);
            await writer.evaluate(theme => localStorage.setItem('logbook:appearance:v1', theme), changed);
            await expect(first.locator('html')).toHaveAttribute('data-theme-preference', changed);
            expect(await initial!.evaluate(element => element.isConnected)).toBe(true);
            await expect(first.getByRole('tab', { name: 'Alimenti', selected: true })).toBeVisible();
            expect(paths).not.toContain('/v1/consent/status');
            first.off('request', record);
            const probe = holdNextForegroundAccess();
            try {
                await writer.evaluate(() => localStorage.setItem('logbook:synthetic-lifecycle-test', 'changed'));
                await expect.poll(probe.observed).toBe(true);
                await expect(first.getByRole('status', { name: 'Caricamento del diario' })).toBeVisible();
                await expect(nav).toHaveCount(0);
            } finally { probe.release(); }
            await expect(first.getByRole('tab', { name: 'Alimenti', selected: true })).toBeVisible();
            expect(receipts()).toBe(0);

            // The foreground boundary must recover the durable workout/timer,
            // not keep an old editor or replay the start operation.
            await nav.getByRole('button', { name: 'Allenamento', exact: true }).click();
            const workout = first.getByRole('region', { name: 'Allenamento account', exact: true });
            await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
            await workout.getByRole('button', { name: 'Energia: 4 su 5' }).click();
            await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
            await expect.poll(receipts).toBe(1);
            await workout.getByRole('button', { name: 'Avvia recupero', exact: true }).click();
            await expect(workout.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();
            const elapsed = async () => {
                const value = await workout.getByLabel('Tempo di recupero', { exact: true }).textContent();
                return value?.trim().split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0) ?? -1;
            };
            await expect.poll(elapsed).toBeGreaterThan(0);
            const before = await elapsed();
            const reenter = async () => {
                const held = holdNextForegroundAccess();
                try {
                    await first.evaluate(() => {
                        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
                        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
                    });
                    await expect.poll(held.observed).toBe(true);
                    await expect(nav).toHaveCount(0);
                } finally { held.release(); }
                await expect(nav.getByRole('button', { name: 'Allenamento', exact: true })).toHaveAttribute('aria-current', 'page');
                await expect(first.getByRole('tab', { name: 'Sessione', selected: true })).toBeVisible();
            };
            await reenter();
            await expect(workout.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();
            await expect.poll(elapsed).toBeGreaterThanOrEqual(before);
            await workout.getByRole('button', { name: 'Termina allenamento', exact: true }).click();
            await workout.getByLabel('Acqua bevuta (litri)').fill('1.5');
            await reenter();
            await expect(workout.getByLabel('Acqua bevuta (litri)')).toHaveValue('1.5');
            await workout.getByRole('button', { name: 'Chiudi e conserva seduta' }).click();
            await reenter();
            await expect(workout.getByRole('button', { name: 'Riprendi allenamento' })).toBeVisible();
            await expect(workout.getByLabel('Acqua bevuta (litri)')).toHaveCount(0);
            await workout.getByRole('button', { name: 'Riprendi allenamento' }).click();
            await expect(workout.getByLabel('Acqua bevuta (litri)')).toHaveValue('1.5');
            expect(receipts()).toBe(1);
        } finally { await writer.close(); }
    });
});


test('account Settings preserve theme, focus and diary navigation across narrow and desktop viewports', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, receipts }) => {
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'home');
        const nav = first.getByRole('navigation', { name: 'Navigazione principale' });
        const settings = first.locator('#view-settings');
        const noOverflow = async () => {
            expect(await first.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
        };
        for (const [viewport, theme, preference] of [
            [{ width: 320, height: 568 }, 'dark', 'Scuro'],
            [{ width: 1280, height: 900 }, 'light', 'Chiaro'],
        ] as const) {
            await first.setViewportSize(viewport);
            await first.getByRole('button', { name: 'Apri impostazioni' }).click();
            const appearance = settings.getByRole('button', { name: /Aspetto e applicazione/ });
            await appearance.click();
            await expect(settings.getByRole('heading', { name: 'Aspetto e applicazione', level: 1 })).toBeFocused();
            await settings.getByRole('radio', { name: preference }).check();
            await expect(first.locator('html')).toHaveAttribute('data-theme', theme);
            await noOverflow();
            await settings.getByRole('button', { name: 'Torna alle impostazioni' }).click();
            await expect(appearance).toBeFocused();

            const privacy = settings.getByRole('button', { name: /^Privacy/ });
            await privacy.click();
            await expect(settings.getByRole('heading', { name: 'Privacy', level: 1 })).toBeFocused();
            for (const [label, close] of [
                ['Informativa sulla privacy', 'Chiudi informativa'],
                ['Termini e condizioni', 'Chiudi termini'],
            ] as const) {
                const trigger = settings.getByRole('button', { name: label, exact: true });
                await trigger.focus();
                await trigger.click();
                const dialog = first.getByRole('dialog', { name: label });
                await expect(dialog).toBeVisible();
                await expect(dialog.getByRole('button', { name: close })).toBeFocused();
                await noOverflow();
                await first.keyboard.press('Escape');
                await expect(dialog).toHaveCount(0);
                await expect(trigger).toBeFocused();
            }
            await settings.getByRole('button', { name: 'Torna alle impostazioni' }).click();
            await expect(privacy).toBeFocused();
            const account = settings.getByRole('button', { name: /Account e accesso/ });
            await account.click();
            await expect(settings.getByRole('region', { name: 'Zona pericolosa' })).toBeVisible();
            await noOverflow();
            await settings.getByRole('button', { name: 'Torna alle impostazioni' }).click();
            await expect(account).toBeFocused();
            const data = settings.getByRole('button', { name: /Dati e backup/ });
            await data.click();
            await expect(settings.getByRole('region', { name: 'Backup personale', exact: true })).toBeVisible();
            await noOverflow();
            await settings.getByRole('button', { name: 'Torna alle impostazioni' }).click();
            await expect(data).toBeFocused();
            await settings.getByRole('button', { name: 'Torna alla Home' }).click();
            await expect(settings).toHaveCount(0);
            await expect(nav.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
            await expect(first.locator('html')).toHaveAttribute('data-theme', theme);
            await noOverflow();
        }
        expect(receipts()).toBe(0);
    });
});

test('the real P4 App preserves an incomplete encrypted plan through navigation, reload and a new session', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts, onlineActivationReceipts, activeReplicaCount }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'nutrition', 'Pianificazione');
        await expect.poll(onlineActivationReceipts).toBe(1);
        expect(activeReplicaCount()).toBe(0);
        const notes = first.getByRole('textbox', { name: /Note/ });
        const days = first.getByLabel(/Giorni ON/);
        const value = 'Bozza privata non inviata';
        await notes.fill(value);
        await days.fill('');
        await expect(first.getByText(/Bozza cifrata conservata/)).toBeVisible();
        const rawDraft = () => first.evaluate(() => {
            const keys = Object.keys(localStorage).filter(key => key.endsWith(':sealed:draft_nutrition_planning'));
            return keys.map(key => localStorage.getItem(key));
        });
        const sealed = await rawDraft();
        expect(sealed).toHaveLength(1);
        expect(sealed[0]).toMatch(/^tlb-sealed:v1:/);
        expect(sealed[0]).not.toContain(value);
        expect(receipts()).toBe(0);
        await first.getByRole('tab', { name: 'Pasti', exact: true }).click();
        await first.getByRole('tab', { name: 'Pianificazione', exact: true }).click();
        await expect(notes).toHaveValue(value);
        await expect(days).toHaveValue('');
        await first.reload();
        await openKindeAccountArchive(first, 'nutrition', 'Pianificazione');
        await expect(notes).toHaveValue(value);
        await expect(days).toHaveValue('');
        expect(await rawDraft()).toEqual(sealed);
        expect(receipts()).toBe(0);

        await second.bringToFront();
        await signIn(second);
        await openKindeAccountArchive(second, 'nutrition', 'Pianificazione');
        await expect(second.getByRole('textbox', { name: /Note/ })).not.toHaveValue(value);
        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openKindeAccountArchive(first, 'nutrition', 'Pianificazione');
        await expect(notes).toHaveValue(value);
        await expect(days).toHaveValue('');
        expect(receipts()).toBe(0);
        await days.fill('3');
        await first.getByRole('button', { name: 'Salva pianificazione' }).click();
        await expect.poll(receipts).toBe(1);
        await expect(notes).toHaveValue(value);
        await expect(days).toHaveValue('3');
        await expect.poll(rawDraft).toEqual([]);
        expect(activeReplicaCount()).toBe(0);
        expect(onlineActivationReceipts()).toBe(1);
    }, { onlineAccount: true });
});

test('the real P4 biometric editor keeps an encrypted draft through reload and commits only on explicit save', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, receipts, onlineActivationReceipts, activeReplicaCount }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        const height = first.getByLabel(/^Altezza/);
        const dob = first.getByLabel('Data di nascita');
        await height.fill('184');
        await dob.fill('2000-01-01');
        await expect(first.getByText(/Bozza cifrata conservata/)).toBeVisible();
        const rawDraft = () => first.evaluate(() => Object.keys(localStorage)
            .filter(key => key.endsWith(':sealed:draft_profile')).map(key => localStorage.getItem(key)));
        const sealed = await rawDraft();
        expect(sealed).toHaveLength(1);
        expect(sealed[0]).toMatch(/^tlb-sealed:v1:/);
        expect(sealed[0]).not.toContain('2000-01-01');
        expect(receipts()).toBe(0);
        await first.reload();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(height).toHaveValue('184');
        await expect(dob).toHaveValue('2000-01-01');
        expect(await rawDraft()).toEqual(sealed);
        expect(receipts()).toBe(0);
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);
        await expect(height).toHaveValue('184');
        await expect(dob).toHaveValue('2000-01-01');
        await expect.poll(rawDraft).toEqual([]);
        expect(activeReplicaCount()).toBe(0);
        expect(onlineActivationReceipts()).toBe(1);
    }, { onlineAccount: true });
});

test('P4 shows the current profile when a saved field diverges and saves only a fresh edit', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        const height = first.getByLabel(/^Altezza/);
        const dob = first.getByLabel('Data di nascita');
        await height.fill('184');
        await dob.fill('2000-01-01');
        const rawDraft = () => first.evaluate(() => Object.keys(localStorage)
            .filter(key => key.endsWith(':sealed:draft_profile')).map(key => localStorage.getItem(key)));
        const original = await rawDraft();
        expect(original).toHaveLength(1);
        expect(receipts()).toBe(0);

        await second.bringToFront();
        await signIn(second);
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await second.getByLabel(/^Altezza/).fill('190');
        await second.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(height).toHaveValue('190');
        await expect(dob).toHaveValue('2000-01-01');
        await expect(first.getByText(/Per i campi in conflitto sono visibili i dati attuali/)).toBeVisible();
        await expect(first.getByRole('button', { name: /Confronta bozza/ })).toHaveCount(0);
        expect(await rawDraft()).toEqual(original);
        expect(receipts()).toBe(1);

        await height.fill('191');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(2);
        await expect(height).toHaveValue('191');
        await expect(dob).toHaveValue('2000-01-01');
        await expect.poll(async () => (await rawDraft())[0]).toMatch(/^tlb-sealed:v1:/);
    }, { onlineAccount: true });
});

test('P4 prefers verified steps to a divergent draft, with the original copy still encrypted', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        const date = '2026-10-12';
        const openSteps = async (page: Page) => {
            await openKindeAccountArchive(page, 'data', 'Attività');
            await page.getByLabel('Giorno attività').fill(date);
            const steps = page.getByRole('region', { name: 'Passi account' });
            await steps.getByRole('button', { name: 'Modifica o riprendi passi' }).click();
            return steps;
        };
        const steps = await openSteps(first);
        const input = steps.getByRole('spinbutton', { name: 'Numero di passi' });
        await input.fill('6000');
        const rawDraft = () => first.evaluate(key => {
            const found = Object.keys(localStorage).find(name => name.endsWith(key));
            return found ? localStorage.getItem(found) : null;
        }, ':sealed:draft:activity-steps:' + date);
        const disputed = await rawDraft();
        expect(disputed).toMatch(/^tlb-sealed:v1:/);

        await second.bringToFront();
        await signIn(second);
        const secondSteps = await openSteps(second);
        await secondSteps.getByRole('spinbutton', { name: 'Numero di passi' }).fill('7000');
        await secondSteps.getByRole('button', { name: 'Salva passi' }).click();
        await expect.poll(receipts).toBe(1);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openSteps(first);
        await expect(input).toHaveValue('7000');
        await expect(steps.getByText('La bozza precedente resta nella copia di recupero.')).toBeVisible();
        expect(await rawDraft()).toBe(disputed);
        expect(receipts()).toBe(1);
        await input.fill('8000');
        await steps.getByRole('button', { name: 'Salva passi' }).click();
        await expect.poll(receipts).toBe(2);
        await expect(steps.getByText(/^8[.\s]?000 passi$/)).toBeVisible();
        expect(await rawDraft()).toMatch(/^tlb-sealed:v1:/);
    }, { onlineAccount: true });
});

test('P4 reopens verified cardio instead of a divergent device draft', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        const date = '2026-10-12';
        const openCardio = async (page: Page) => {
            await openKindeAccountArchive(page, 'data', 'Attività');
            await page.getByLabel('Giorno attività').fill(date);
            return page.getByRole('region', { name: 'Cardio del giorno' });
        };
        const cardio = await openCardio(first);
        const duration = cardio.getByRole('spinbutton', { name: 'Durata (min)' });
        const edit = cardio.getByRole('button', { name: 'Modifica Camminata' });
        const save = cardio.getByRole('button', { name: 'Salva cardio' });
        await cardio.getByRole('button', { name: 'Aggiungi o riprendi cardio' }).click();
        await cardio.getByRole('combobox', { name: /^Modalità/ }).selectOption('walk');
        await duration.fill('30');
        await cardio.getByRole('combobox', { name: /^Intensità/ }).selectOption('moderate');
        await save.click();
        await expect.poll(receipts).toBe(1);

        await edit.click();
        await duration.fill('25');
        const rawDraft = () => first.evaluate(key => {
            const found = Object.keys(localStorage).find(name => name.endsWith(key));
            return found ? localStorage.getItem(found) : null;
        }, ':sealed:draft:activity-cardio:' + date);
        const older = await rawDraft();
        expect(older).toMatch(/^tlb-sealed:v1:/);

        await second.bringToFront();
        await signIn(second);
        const other = await openCardio(second);
        await other.getByRole('button', { name: 'Modifica Camminata' }).click();
        await other.getByRole('spinbutton', { name: 'Durata (min)' }).fill('40');
        await other.getByRole('button', { name: 'Salva cardio' }).click();
        await expect.poll(receipts).toBe(2);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openCardio(first);
        await edit.click();
        await expect(duration).toHaveValue('40');
        await expect(cardio.getByText('La bozza precedente resta nella copia di recupero.')).toBeVisible();
        expect(await rawDraft()).toBe(older);
        expect(receipts()).toBe(2);
        await duration.fill('45');
        await save.click();
        await expect.poll(receipts).toBe(3);
        await expect(cardio.getByText(/45 min/)).toBeVisible();
        await expect.poll(rawDraft).toMatch(/^tlb-sealed:v1:/);
    }, { onlineAccount: true });
});

test('P4 reopens the verified exercise and preserves a divergent local copy', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'training', 'Esercizi');
        const editor = first.getByRole('region', { name: 'Bozza esercizio account' });
        const name = editor.getByRole('textbox', { name: 'Nome esercizio' });
        const save = editor.getByRole('button', { name: 'Salva', exact: true });
        const edit = async (page: Page, exercise: string) => {
            await page.getByRole('button', { name: 'Apri dettaglio di ' + exercise, exact: true }).click();
            await page.getByRole('region', { name: 'Dettaglio esercizio' }).getByRole('button', { name: 'Modifica', exact: true }).click();
        };

        await first.getByRole('button', { name: 'Crea o riprendi esercizio' }).click();
        await name.fill('Rematore sintetico');
        await save.click();
        await expect.poll(receipts).toBe(1);
        await edit(first, 'Rematore sintetico');
        await name.fill('Bozza rematore');

        await second.bringToFront();
        await signIn(second);
        await openKindeAccountArchive(second, 'training', 'Esercizi');
        await edit(second, 'Rematore sintetico');
        await second.getByRole('textbox', { name: 'Nome esercizio' }).fill('Rematore aggiornato');
        await second.getByRole('region', { name: 'Bozza esercizio account' }).getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(receipts).toBe(2);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openKindeAccountArchive(first, 'training', 'Esercizi');
        await edit(first, 'Rematore aggiornato');
        await expect(name).toHaveValue('Rematore aggiornato');
        await expect(editor.getByText('La bozza precedente resta nella copia di recupero.')).toBeVisible();
        expect(receipts()).toBe(2);
        await name.fill('Rematore confermato');
        await save.click();
        await expect.poll(receipts).toBe(3);
        await expect(first.getByRole('button', { name: 'Apri dettaglio di Rematore confermato', exact: true })).toBeVisible();
    }, { onlineAccount: true });
});

test('P4 reopens the verified routine when its local draft diverges', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        const openRoutines = async (page: Page) => {
            await openKindeAccountArchive(page, 'training', 'Schede');
            return page.getByRole('region', { name: 'Schede allenamento account' });
        };
        const routines = await openRoutines(first);
        const editor = routines.getByRole('region', { name: 'Bozza scheda account' });
        const name = editor.getByRole('textbox', { name: 'Nome scheda' });
        const save = editor.getByRole('button', { name: /^Salva(?: modifiche)?$/ });
        const edit = async (list: typeof routines) => {
            await list.getByRole('button', { name: 'Opzioni' }).click();
            await list.getByRole('menuitem', { name: 'Modifica' }).click();
        };

        await routines.getByRole('button', { name: 'Crea o riprendi scheda' }).click();
        await name.fill('Scheda sintetica');
        await save.click();
        await expect.poll(receipts).toBe(1);
        await edit(routines);
        await name.fill('Scheda in bozza');

        await second.bringToFront();
        await signIn(second);
        const other = await openRoutines(second);
        await edit(other);
        await other.getByRole('textbox', { name: 'Nome scheda' }).fill('Scheda aggiornata');
        await other.getByRole('region', { name: 'Bozza scheda account' }).getByRole('button', { name: /^Salva(?: modifiche)?$/ }).click();
        await expect.poll(receipts).toBe(2);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openRoutines(first);
        await edit(routines);
        await expect(name).toHaveValue('Scheda aggiornata');
        await expect(editor.getByText('La bozza precedente resta nella copia di recupero.')).toBeVisible();
        expect(receipts()).toBe(2);
        await name.fill('Scheda confermata');
        await save.click();
        await expect.poll(receipts).toBe(3);
        await expect(routines.getByText('Scheda confermata', { exact: true })).toBeVisible();
    }, { onlineAccount: true });
});

test('P4 reopens the verified training cycle and keeps its routine', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'training', 'Schede');
        await first.getByRole('button', { name: 'Crea o riprendi scheda' }).click();
        const routine = first.getByRole('region', { name: 'Bozza scheda account' });
        await routine.getByRole('textbox', { name: 'Nome scheda' }).fill('Scheda del ciclo');
        await routine.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(receipts).toBe(1);

        const openCycles = async (page: Page) => {
            await openKindeAccountArchive(page, 'training', 'Pianificazione');
            return page.getByRole('region', { name: 'Cicli di allenamento account' });
        };
        const cycles = await openCycles(first);
        const name = cycles.getByLabel('Nome ciclo', { exact: true });
        const edit = async (list: typeof cycles, title: string) => {
            const cycle = list.getByRole('article').filter({ hasText: title });
            await cycle.getByRole('button', { name: 'Opzioni' }).click();
            await cycle.getByRole('menuitem', { name: 'Modifica' }).click();
        };
        await cycles.getByRole('button', { name: 'Nuovo o riprendi ciclo' }).click();
        await name.fill('Ciclo sintetico');
        await cycles.getByRole('combobox', { name: 'Aggiungi scheda alla sequenza' }).fill('Scheda del ciclo');
        await cycles.getByRole('option', { name: /Scheda del ciclo/ }).click();
        await cycles.getByRole('button', { name: 'Salva ciclo', exact: true }).click();
        await expect.poll(receipts).toBe(2);

        await edit(cycles, 'Ciclo sintetico');
        await name.fill('Ciclo in bozza');
        await second.bringToFront();
        await signIn(second);
        const other = await openCycles(second);
        await edit(other, 'Ciclo sintetico');
        await other.getByLabel('Nome ciclo', { exact: true }).fill('Ciclo aggiornato');
        await other.getByRole('button', { name: 'Salva modifiche', exact: true }).click();
        await expect.poll(receipts).toBe(3);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openCycles(first);
        await edit(cycles, 'Ciclo aggiornato');
        await expect(name).toHaveValue('Ciclo aggiornato');
        await expect(cycles.getByRole('heading', { name: 'Sequenza rotazione schede (1)' })).toBeVisible();
        await expect(cycles.getByText('La bozza precedente resta nella copia di recupero.')).toBeVisible();
        expect(receipts()).toBe(3);
        await name.fill('Ciclo confermato');
        await cycles.getByRole('button', { name: 'Salva modifiche', exact: true }).click();
        await expect.poll(receipts).toBe(4);
        await expect(cycles.getByRole('article').filter({ hasText: 'Ciclo confermato' })).toBeVisible();
    }, { onlineAccount: true });
});

test('P4 reopens verified workout history and keeps the previous encrypted edit', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'training', 'Sessione');
        const workout = first.getByRole('region', { name: 'Allenamento account', exact: true });
        await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
        await workout.getByRole('button', { name: 'Energia: 4 su 5' }).click();
        await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
        await expect.poll(receipts).toBe(1);
        await workout.getByRole('button', { name: 'Termina allenamento', exact: true }).click();
        await workout.getByRole('button', { name: 'Umore: 4 su 5' }).click();
        await workout.getByRole('button', { name: 'Salva e termina', exact: true }).click();
        await expect.poll(receipts).toBe(2);
        await workout.getByRole('dialog').getByRole('button', { name: 'Chiudi e torna alla Home' }).click();

        const editHistory = async (page: Page) => {
            await openKindeAccountArchive(page, 'training', 'Storico');
            await page.getByRole('article').getByRole('button', { name: 'Opzioni' }).click();
            await page.getByRole('menuitem', { name: 'Modifica allenamento' }).click();
            return page.getByRole('region', { name: 'Editor dello storico allenamenti' });
        };
        const editor = await editHistory(first);
        const water = editor.getByLabel('Acqua bevuta (litri)');
        await water.fill('0.5');
        const rawDraft = () => first.evaluate(() => {
            const found = Object.keys(localStorage).find(name => name.endsWith(':sealed:draft:history-workout'));
            return found ? localStorage.getItem(found) : null;
        });
        const older = await rawDraft();
        expect(older).toMatch(/^tlb-sealed:v1:/);

        await second.bringToFront();
        await signIn(second);
        const other = await editHistory(second);
        await other.getByLabel('Acqua bevuta (litri)').fill('1.5');
        await other.getByRole('button', { name: 'Salva modifiche', exact: true }).click();
        await expect.poll(receipts).toBe(3);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await editHistory(first);
        await expect(water).toHaveValue('1.5');
        await expect(editor.getByText('La bozza precedente resta nella copia di recupero.')).toBeVisible();
        expect(await rawDraft()).toBe(older);
        expect(receipts()).toBe(3);
        await water.fill('2');
        await editor.getByRole('button', { name: 'Salva modifiche', exact: true }).click();
        await expect.poll(receipts).toBe(4);
        await expect(first.getByText('1 sessione registrata', { exact: true })).toBeVisible();
        await expect.poll(rawDraft).toMatch(/^tlb-sealed:v1:/);
    }, { onlineAccount: true });
});

test('P4 starts a fresh workout when another device closed the old active draft', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        const open = async (page: Page) => {
            await openKindeAccountArchive(page, 'training', 'Sessione');
            return page.getByRole('region', { name: 'Allenamento account', exact: true });
        };
        const start = async (workout: ReturnType<Page['getByRole']>) => {
            await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
            await workout.getByRole('button', { name: 'Energia: 4 su 5' }).click();
            await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
        };
        const firstWorkout = await open(first);
        await start(firstWorkout);
        await expect.poll(receipts).toBe(1);
        await firstWorkout.getByRole('button', { name: 'Avvia recupero', exact: true }).click();
        await expect(firstWorkout.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();

        await second.bringToFront();
        await signIn(second);
        const secondWorkout = await open(second);
        await secondWorkout.getByRole('button', { name: 'Riprendi allenamento', exact: true }).click();
        await secondWorkout.getByRole('button', { name: 'Termina allenamento', exact: true }).click();
        await secondWorkout.getByRole('button', { name: 'Umore: 4 su 5' }).click();
        await secondWorkout.getByRole('button', { name: 'Salva e termina', exact: true }).click();
        await expect.poll(receipts).toBe(2);

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await open(first);
        await firstWorkout.getByRole('button', { name: 'Riprendi allenamento', exact: true }).click();
        await expect(firstWorkout.getByText('La seduta condivisa è cambiata o il salvataggio va verificato. La copia sul dispositivo è conservata.')).toBeVisible();
        await expect(firstWorkout.getByRole('button', { name: 'Sincronizza seduta' })).toHaveCount(0);
        await firstWorkout.getByRole('button', { name: 'Chiudi e conserva seduta' }).click();
        expect(receipts()).toBe(2);
        await start(firstWorkout);
        await expect.poll(receipts).toBe(3);
        await expect(firstWorkout.getByText('La bozza precedente resta nella copia di recupero.')).toBeVisible();
        await expect(firstWorkout.getByRole('button', { name: 'Avvia recupero', exact: true })).toBeVisible();
    }, { onlineAccount: true });
});

test('P4 confirms account deletion on the requesting device only after terminal erasure', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts, finishAccountErasure }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await first.getByLabel(/^Altezza/).fill('184');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);

        const owner = await first.evaluate(() => {
            const prefix = 'logbook:v2:';
            const suffix = ':secure-vault-control';
            const key = Object.keys(localStorage).find(item => item.startsWith(prefix + 'user:k_') && item.endsWith(suffix));
            return key?.slice(prefix.length, -suffix.length);
        });
        expect(owner).toMatch(/^user:k_[A-Za-z0-9_-]{43}$/);
        if (!owner) throw new Error('Missing local vault owner');

        await second.bringToFront();
        await signIn(second);
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await expect(second.getByLabel(/^Altezza/)).toHaveValue('184');

        await first.bringToFront();
        await first.reload();
        await signIn(first);
        await openKindeAccountArchive(first, 'home');
        await first.getByRole('button', { name: 'Apri impostazioni' }).click();
        await first.getByRole('button', { name: /Account e accesso/ }).click();
        await first.getByText('Cancellazione account', { exact: true }).click();
        await first.getByRole('checkbox', { name: 'Confermo di voler cancellare l’account TheLogBook.' }).check();
        const retained = await readKindeSealedArchive(first, owner);
        const otherRetained = await readKindeSealedArchive(second, owner);
        expect(retained).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
        expect(otherRetained).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
        const authorization = first.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/kinde/deletion/start');
        const confirmation = first.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/kinde/deletion/callback');
        await first.getByRole('button', { name: 'Conferma la tua identità per cancellare l’account' }).click();
        const started = await authorization;
        if (started.status() !== 200) {
            const error = (await started.json()).error;
            throw new Error('Deletion authorization failed (' + started.status() + ', ' + error + ')');
        }
        expect((await confirmation).status()).toBe(200);
        await first.getByRole('link', { name: 'Torna a TheLogBook per verificare la ricevuta' }).click();

        const verify = first.getByRole('button', { name: 'Verifica la ricevuta di cancellazione' });
        await first.getByText('Cancellazione account', { exact: true }).click();
        await verify.click();
        await expect(first.getByRole('status').filter({ hasText: /cancellazione dell.account è in corso/ })).toBeVisible();
        expect(await readKindeSealedArchive(first, owner)).toBe(retained);
        expect(receipts()).toBe(1);

        await finishAccountErasure();
        expect(receipts()).toBe(0);
        await verify.click();
        await expect(first.getByRole('status').filter({ hasText: 'La copia locale di questo account è stata rimossa.' })).toBeVisible();
        expect(await readKindeSealedArchive(first, owner)).toBeUndefined();
        expect(await readKindeSealedArchive(second, owner)).toBe(otherRetained);
        await second.reload();
        await expect(second.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
        await expect(second.getByRole('navigation', { name: 'Navigazione principale' })).toHaveCount(0);
        expect(await readKindeSealedArchive(second, owner)).toBe(otherRetained);
    }, { onlineAccount: true, accountDeletion: true });
});

test('P4 food creation shares one encrypted draft between archive and meals, without automatic save', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, receipts, activeReplicaCount }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'nutrition', 'Alimenti');
        await first.getByRole('button', { name: 'Crea alimento', exact: true }).click();
        await first.getByLabel('Nome alimento *').fill('Alimento privato');
        await first.getByLabel('Pro (g)', { exact: true }).fill('5');
        await expect(first.getByText('Bozza alimento cifrata conservata su questo dispositivo.')).toBeVisible();
        const rawDraft = () => first.evaluate(() => Object.keys(localStorage)
            .filter(key => key.endsWith(':sealed:draft_custom_food')).map(key => localStorage.getItem(key)));
        const sealed = await rawDraft();
        expect(sealed).toHaveLength(1);
        expect(sealed[0]).toMatch(/^tlb-sealed:v1:/);
        expect(sealed[0]).not.toContain('Alimento privato');
        expect(receipts()).toBe(0);
        await first.getByRole('button', { name: 'Annulla', exact: true }).click();
        await expect(first.getByLabel('Nome alimento *')).toHaveCount(0);
        await first.getByRole('tab', { name: 'Pasti' }).click();
        await first.getByRole('button', { name: 'Riprendi bozza alimento' }).click();
        await expect(first.getByRole('tab', { name: 'Alimenti', selected: true })).toBeVisible();
        await expect(first.getByLabel('Nome alimento *')).toHaveValue('Alimento privato');
        await expect(first.getByLabel('Pro (g)', { exact: true })).toHaveValue('5');
        await first.getByRole('tab', { name: 'Storico', exact: true }).click();
        await first.getByRole('tab', { name: 'Alimenti', exact: true }).click();
        await expect(first.getByLabel('Nome alimento *')).toHaveValue('Alimento privato');
        expect(await rawDraft()).toEqual(sealed);
        await first.reload();
        await openKindeAccountArchive(first, 'nutrition', 'Alimenti');
        await expect(first.getByLabel('Nome alimento *')).toHaveValue('Alimento privato');
        expect(await rawDraft()).toEqual(sealed);
        expect(receipts()).toBe(0);
        await first.getByLabel('Carbo (g)', { exact: true }).fill('20');
        await first.getByLabel('Grassi (g)', { exact: true }).fill('0');
        await first.getByRole('button', { name: 'Salva alimento', exact: true }).click();
        await expect.poll(receipts).toBe(1);
        await expect.poll(rawDraft).toEqual([]);
        await expect(first.getByText('Alimento privato', { exact: true })).toBeVisible();
        expect(activeReplicaCount()).toBe(0);
    }, { onlineAccount: true });
});

test('P4 meal portion recovers an incomplete input after navigation and reload, without automatic save', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, receipts, activeReplicaCount }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'nutrition', 'Alimenti');
        await first.getByRole('button', { name: 'Crea alimento', exact: true }).click();
        await first.getByLabel('Nome alimento *').fill('Pasto sintetico');
        await first.getByLabel('Pro (g)', { exact: true }).fill('10');
        await first.getByLabel('Carbo (g)', { exact: true }).fill('20');
        await first.getByLabel('Grassi (g)', { exact: true }).fill('5');
        await first.getByRole('button', { name: 'Salva alimento', exact: true }).click();
        await expect.poll(receipts).toBe(1);
        await first.getByRole('button', { name: 'Aggiungi Pasto sintetico a Pranzo' }).click();
        await expect.poll(receipts).toBe(2);
        await openKindeAccountArchive(first, 'nutrition', 'Pasti');
        await first.getByRole('button', { name: 'Modifica porzione di Pasto sintetico' }).click();
        await first.getByRole('button', { name: 'Chiudi modifica porzione' }).click();
        await expect(first.getByRole('button', { name: 'Riprendi bozza porzione' })).toHaveCount(0);
        await first.getByRole('button', { name: 'Modifica porzione di Pasto sintetico' }).click();
        const quantity = first.getByLabel(/^Quantità \(/);
        await quantity.fill('');
        await first.getByLabel('Pasto', { exact: true }).selectOption('Cena');
        const rawDraft = () => first.evaluate(() => Object.keys(localStorage)
            .filter(key => key.endsWith(':sealed:draft_meal_portion')).map(key => localStorage.getItem(key)));
        const sealed = await rawDraft();
        expect(sealed).toHaveLength(1);
        expect(sealed[0]).toMatch(/^tlb-sealed:v1:/);
        expect(receipts()).toBe(2);
        await first.getByRole('button', { name: 'Chiudi modifica porzione' }).click();
        await expect(quantity).toHaveCount(0);
        await first.getByRole('button', { name: 'Riprendi bozza porzione' }).click();
        await expect(quantity).toHaveValue('');
        await first.getByRole('tab', { name: 'Storico', exact: true }).click();
        await first.reload();
        await openKindeAccountArchive(first, 'nutrition', 'Pasti');
        await expect(quantity).toHaveValue('');
        await expect(first.getByLabel('Pasto', { exact: true })).toHaveValue('Cena');
        expect(await rawDraft()).toEqual(sealed);
        expect(receipts()).toBe(2);
        await quantity.fill('150');
        await first.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(receipts).toBe(3);
        await expect.poll(rawDraft).toEqual([]);
        await expect(first.getByRole('button', { name: 'Modifica porzione di Pasto sintetico' })).toContainText('150');
        expect(activeReplicaCount()).toBe(0);
    }, { onlineAccount: true });
});

test('P4 supplement form and separate dated amounts survive navigation, reload and individual ACK', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, receipts, activeReplicaCount }) => {
        await first.bringToFront();
        await signIn(first);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await first.getByRole('button', { name: 'Conferma consenso' }).click();
        await openKindeAccountArchive(first, 'nutrition', 'Integratori');
        await first.getByRole('button', { name: /Nuovo integratore/ }).click();
        await first.getByLabel('Nome integratore').fill('Integratore sintetico');
        await first.getByLabel('Dose singola (opzionale)').fill('2');
        await first.getByRole('button', { name: 'Annulla', exact: true }).click();
        await first.reload();
        await openKindeAccountArchive(first, 'nutrition', 'Integratori');
        await expect(first.getByLabel('Nome integratore')).toHaveValue('Integratore sintetico');
        const rawDraft = () => first.evaluate(() => Object.keys(localStorage)
            .filter(key => key.endsWith(':sealed:draft_supplements')).map(key => localStorage.getItem(key)));
        const sealed = await rawDraft();
        expect(sealed).toHaveLength(1);
        expect(sealed[0]).toMatch(/^tlb-sealed:v1:/);
        expect(sealed[0]).not.toContain('Integratore sintetico');
        expect(receipts()).toBe(0);
        await first.getByRole('button', { name: 'Salva', exact: true }).click();
        await expect.poll(receipts).toBe(1);
        await expect.poll(rawDraft).toEqual([]);
        const amount = first.getByLabel('Quantità assunzione Integratore sintetico');
        await amount.fill('3');
        await first.getByRole('button', { name: /Giorno precedente/ }).click();
        await expect(amount).toHaveValue('2');
        await amount.fill('4');
        await first.getByRole('tab', { name: 'Pasti', exact: true }).click();
        await first.reload();
        await openKindeAccountArchive(first, 'nutrition', 'Integratori');
        await expect(amount).toHaveValue('3');
        expect(receipts()).toBe(1);
        await first.getByRole('button', { name: '+ Aggiungi', exact: true }).click();
        await expect.poll(receipts).toBe(2);
        await expect(amount).toHaveValue('2');
        expect(await rawDraft()).toHaveLength(1);
        await first.getByRole('button', { name: /Giorno precedente/ }).click();
        await expect(amount).toHaveValue('4');
        await first.getByRole('button', { name: '+ Aggiungi', exact: true }).click();
        await expect.poll(receipts).toBe(3);
        await expect.poll(rawDraft).toEqual([]);
        expect(activeReplicaCount()).toBe(0);
    }, { onlineAccount: true });
});
