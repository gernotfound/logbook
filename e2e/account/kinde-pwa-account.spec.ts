import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '../fixtures';
import { withKindeHostedPwa } from './kindeHostedFixture';
import { openKindeAccountArchive, readKindeSealedArchive } from './kindeReplicaFixture';
import { continueAsGuestWithLegalConsent } from '../guest-onboarding';
import { acceptHealthConsent, signIn, signOutFromArchive } from './kindePwaAccountFlow';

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
        await expect(first.getByRole('button', { name: 'Apri il diario', exact: true })).toHaveCount(0);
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
        await expect(first.getByRole('button', { name: 'Apri il diario', exact: true })).toHaveCount(0);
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
        // unchanged device key and ask for the live head: a diary that did not
        // change is not downloaded again.
        const reentryPaths: string[] = [];
        const record = (request: import('@playwright/test').Request) => reentryPaths.push(new URL(request.url()).pathname);
        second.on('request', record);
        const reentry = holdNextForegroundAccess();
        const retainedNavigation = await nav.elementHandle();
        try {
            await second.evaluate(() => window.dispatchEvent(new Event('focus')));
            await expect.poll(reentry.observed).toBe(true);
            await expect(nav).toBeVisible();
            await expect(second.getByRole('status', { name: 'Caricamento del diario' })).toHaveCount(0);
            await expect(second.getByRole('tab', { name: 'Alimenti', selected: true })).toBeVisible();
        } finally { reentry.release(); }
        await expect.poll(() => reentryPaths).toEqual([
            '/v1/consent/status', '/v1/cloud-key/sync', '/v1/sync/online/status', '/v1/consent/status',
        ]);
        expect(await retainedNavigation!.evaluate(element => element.isConnected)).toBe(true);
        await expect(nav.getByRole('button', { name: 'Nutrizione' })).toHaveAttribute('aria-current', 'page');
        second.off('request', record);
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

        // Returning to A must show A's own diary from the server, not B's latest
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

test('suspends public account editing on disconnect and completes the interrupted save after a new login', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts, tokenExchanges, holdNextForegroundAccess }) => {
        await signIn(first);
        await acceptHealthConsent(first);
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
        // Without a connection only the workout is offered.
        await expect(first.getByText(/^Senza rete\. L’allenamento funziona/)).toBeVisible();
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
        await first.route('**/v1/sync/online/commit', route => route.abort('failed'));
        await first.getByLabel(/^Altezza/).fill('185');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect(first.getByText(/^Salvataggio non riuscito/)).toBeVisible();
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
        await first.unroute('**/v1/sync/online/commit');
        await first.bringToFront();
        await first.context().setOffline(false);
        await expect(first.getByText('La sessione è terminata. Accedi nuovamente per continuare.')).toBeVisible();
        await expect(nav).toHaveCount(0);
        expect(await readKindeSealedArchive(first, owner)).toBe(pending);
        expect(receipts()).toBe(1);

        await signIn(first);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        // The last written value is saved without asking anything.
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('185');
        expect(receipts()).toBe(2);
        expect(tokenExchanges()).toBe(3);
        await first.reload();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('185');
        expect(receipts()).toBe(2);
    });
});

test('a save without connection says so, stays on the device and is retried until it is online', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, receipts }) => {
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        const height = first.getByLabel(/^Altezza/);
        const save = first.getByRole('button', { name: 'Salva profilo biometrico' });
        const failed = first.getByText(/^Salvataggio non riuscito/);

        // Nothing reaches the server, not even the check that precedes a save.
        await first.route('**/v1/**', route => route.abort('failed'));
        await height.fill('184');
        await save.click();
        await expect(failed).toBeVisible();
        expect(receipts()).toBe(0);
        await first.getByRole('button', { name: 'Riprova' }).click();
        await expect(failed).toBeVisible();
        await first.unroute('**/v1/**');
        await first.getByRole('button', { name: 'Riprova' }).click();
        await expect(height).toHaveValue('184');
        await expect.poll(receipts).toBe(1);

        // Without touching anything, the app completes the next one by itself.
        await first.route('**/v1/**', route => route.abort('failed'));
        await height.fill('185');
        await save.click();
        await expect(failed).toBeVisible();
        await first.unroute('**/v1/**');
        await expect(height).toHaveValue('185', { timeout: 20_000 });
        expect(receipts()).toBe(2);
    });
});

test('asks again for consent when the legal texts change and keeps the diary', async ({ browser }) => {
    test.setTimeout(60_000);
    await withKindeHostedPwa(browser, async ({ first, receipts, publishLegalTexts }) => {
        const nav = first.getByRole('navigation', { name: 'Navigazione principale' });
        const save = first.getByRole('button', { name: 'Salva profilo biometrico' });
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await first.getByLabel(/^Altezza/).fill('184');
        await save.click();
        await expect.poll(receipts).toBe(1);

        publishLegalTexts('9.9.9');
        await first.reload();
        const confirm = first.getByRole('button', { name: 'Conferma consenso' });
        await expect(confirm).toBeDisabled();
        await expect(nav).toHaveCount(0);
        // Each statement starts with its own box: none may trail the previous one.
        const boxes = await first.getByRole('region', { name: 'Nuovi testi legali' }).getByRole('checkbox')
            .evaluateAll(items => items.map(item => Math.round(item.getBoundingClientRect().left)));
        expect(boxes).toHaveLength(3);
        expect(new Set(boxes).size).toBe(1);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('184');
        await first.getByLabel(/^Altezza/).fill('185');
        await save.click();
        await expect.poll(receipts).toBe(2);

        await first.reload();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('185');
        await expect(confirm).toHaveCount(0);
    });
});

test('starts and completes a workout from the styled account PWA', async ({ browser }) => {
    test.setTimeout(60_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts }) => {
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'training', 'Sessione');
        await expect(first.locator('#app-container')).toBeVisible();
        await expect(first.locator('#auth-overlay')).toHaveCSS('position', 'static');
        expect(await first.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        const workout = first.getByRole('region', { name: 'Allenamento account', exact: true });
        await expect(workout.getByRole('button', { name: 'Allenamento libero', exact: true })).toBeVisible();
        await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
        await workout.getByRole('button', { name: 'Energia: 4 su 5' }).click();
        await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
        await workout.getByRole('button', { name: 'Termina allenamento', exact: true }).click();
        await workout.getByRole('button', { name: 'Umore: 4 su 5' }).click();
        expect(receipts()).toBe(0);
        await workout.getByRole('button', { name: 'Salva e termina', exact: true }).click();
        await expect.poll(receipts).toBe(1);
        const report = workout.getByRole('dialog');
        await expect(report.getByText('Allenamento completato', { exact: true })).toBeVisible();
        await report.getByRole('button', { name: 'Chiudi e torna alla Home' }).click();
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
        await openKindeAccountArchive(first, 'training', 'Sessione');
        await expect(workout.getByRole('button', { name: 'Allenamento libero', exact: true })).toBeVisible();

        await signIn(second);
        await openKindeAccountArchive(second, 'training', 'Storico');
        await expect(second.getByText('1 sessione registrata', { exact: true })).toBeVisible();
        expect(receipts()).toBe(1);
    });
});

test('keeps an account workout usable while the network is off and saves it once when it returns', async ({ browser }) => {
    test.setTimeout(60_000);
    await withKindeHostedPwa(browser, async ({ first, receipts }) => {
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'training', 'Sessione');
        const nav = first.getByRole('navigation', { name: 'Navigazione principale' });
        const workout = first.getByRole('region', { name: 'Allenamento account', exact: true });
        await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
        await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
        await workout.getByRole('button', { name: 'Avvia recupero', exact: true }).click();
        await first.context().setOffline(true);
        // The workout goes on as before: only another page needs the network.
        await nav.getByRole('button', { name: 'Nutrizione' }).click();
        const notice = first.getByText(/^Senza rete puoi usare soltanto l’allenamento/);
        await expect(notice).toBeVisible();
        await first.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(notice).toHaveCount(0);
        await expect(first.getByText(/Senza rete/)).toHaveCount(0);
        await expect(workout.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();
        expect(await first.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await workout.getByRole('button', { name: 'Termina allenamento', exact: true }).click();
        await workout.getByRole('button', { name: 'Umore: 4 su 5' }).click();
        await workout.getByRole('button', { name: 'Salva e termina', exact: true }).click();
        await expect(workout.getByRole('dialog').getByText(/non ancora salvato online/)).toBeVisible();
        expect(receipts()).toBe(0);
        await first.context().setOffline(false);
        await expect.poll(receipts).toBe(1);
        await expect(first.getByText(/non ancora salvato online/)).toHaveCount(0);
        await workout.getByRole('dialog').getByRole('button', { name: 'Chiudi e torna alla Home' }).click();
        await openKindeAccountArchive(first, 'training', 'Storico');
        await expect(first.getByText('1 sessione registrata', { exact: true })).toBeVisible();
        expect(receipts()).toBe(1);
    });
});

test('downloads a readable Kinde account backup that Settings refuses to load back', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, receipts }) => {
        await signIn(first);
        await acceptHealthConsent(first);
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

        await expect(first.getByRole('button', { name: /ripristin/i })).toHaveCount(0);
        await first.getByLabel('File di condivisione JSON').setInputFiles({
            name: download.suggestedFilename(), mimeType: 'application/json', buffer: backup,
        });
        await first.getByRole('button', { name: 'Avvia importazione' }).click();
        await expect(first.getByText(/Questo file è una copia del diario/)).toBeVisible();
        await expect(first.getByRole('alertdialog')).toHaveCount(0);
        expect(receipts()).toBe(1);
    });
});

test('P4 erases the prior health generation and saves again through a renewed consent', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts, finishHealthErasure }) => {
        await signIn(first);
        await acceptHealthConsent(first);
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
        await expect(first.getByText(/Il consenso è revocato e il diario è chiuso/)).toBeVisible();

        const cleanup = (page: Page) => page.getByRole('button', {
            name: 'Rimuovi i dati sanitari da questo dispositivo', exact: true,
        });
        await expect(cleanup(first)).toHaveCount(0);
        expect(await readKindeSealedArchive(first, owner)).toBe(beforeWithdrawal);

        const rights = first.getByRole('region', { name: 'Accesso ai dati online dopo la revoca' });
        await rights.getByRole('button', { name: 'Cerca i dati online ancora disponibili' }).click();
        const link = rights.getByRole('link', { name: 'Scarica i dati trovati' });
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

        await finishHealthErasure();
        await first.reload();
        await first.getByRole('button', { name: 'Ridai il consenso sanitario' }).click();
        await expect(first.getByRole('region', { name: 'Nuovo consenso sanitario' })).toBeVisible();
        await expect(rights).toHaveCount(0);
        for (const [page, viewport] of [
            [first, { width: 1280, height: 800 }],
            [second, { width: 390, height: 844 }],
        ] as const) {
            await page.setViewportSize(viewport);
            await page.reload();
            if (page === second) await signIn(second);
            await expect(cleanup(page)).toBeVisible();
            await cleanup(page).scrollIntoViewIfNeeded();
            await expect(cleanup(page)).toBeInViewport({ ratio: 1 });
            await cleanup(page).click({ trial: true });
        }
        expect(await readKindeSealedArchive(second, owner)).toBe(secondArchive);

        await cleanup(second).click();
        await expect(second.getByRole('status').filter({
            hasText: 'I dati del diario sono stati eliminati da questo dispositivo.',
        })).toBeVisible();
        expect(await readKindeSealedArchive(second, owner)).toBeUndefined();
        expect(await readKindeSealedArchive(first, owner)).toBe(beforeWithdrawal);
        const marker = `logbook:v2:${owner}:health-consent-withdrawal`;
        expect(await second.evaluate(key => localStorage.getItem(key), marker)).toBe('withdrawn');
        await expect(second.getByRole('button', { name: 'Apri il diario', exact: true })).toHaveCount(0);

        expect(receipts()).toBe(0);
        await second.getByRole('button', { name: 'Ridai il consenso sanitario' }).click();
        const renewed = second.getByRole('region', { name: 'Nuovo consenso sanitario' });
        await acceptHealthConsent(renewed);
        await expect(second.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
        await signIn(second, true);
        const prepare = second.getByRole('region', { name: 'Preparazione del nuovo diario' });
        await prepare.getByRole('checkbox', { name: /Confermo di voler eliminare da questo dispositivo i dati di prima della revoca/ }).check();
        await prepare.getByRole('button', { name: 'Elimina i dati di prima e continua' }).click();
        await openKindeAccountArchive(second, 'data', 'Biometria');
        const height = second.getByLabel(/^Altezza/);
        await expect(height).toHaveValue('');
        await height.fill('191');
        await second.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);
        await expect(height).toHaveValue('191');
        expect(await readKindeSealedArchive(first, owner)).toBe(beforeWithdrawal);

        // Leaving keeps the consent generation: the next sign-in opens at once.
        await signOutFromArchive(second);
        await signIn(second);
        await expect(prepare).toHaveCount(0);
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await expect(height).toHaveValue('191');
    });
});

test('P4 transfers the encrypted guest archive once and retires only the transferred device copy', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, second, sessions, receipts, oauthStatuses }) => {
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

        await test.step('Complete a guest workout with a running rest timer', async () => {
            await first.getByRole('button', { name: 'Allenamento', exact: true }).click();
            await first.getByRole('tab', { name: 'Sessione', exact: true }).click();
            await first.getByRole('button', { name: 'Allenamento libero' }).click();
            await first.getByRole('button', { name: 'Salta check-in e inizia' }).click();
            await first.getByRole('button', { name: 'Avvia recupero', exact: true }).click();
            await expect(first.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();
            await first.getByRole('button', { name: /Termina/ }).click();
            await first.getByRole('button', { name: 'Salva e termina' }).click();
            await first.getByRole('dialog').getByRole('button', { name: 'Chiudi', exact: true }).click();
        });

        await test.step('Register and wait for the hosted OAuth callback', async () => {
            const guest = first.locator('.guest-banner');
            await guest.getByRole('button', { name: 'Accedi', exact: true }).click();
            const transition = first.getByRole('dialog', { name: 'Crea il tuo account' });
            await expect(transition.getByRole('button', { name: 'Crea un account' })).toBeDisabled();
            await transition.getByRole('button', { name: 'Torna al diario' }).click();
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
            await expect(transition.getByRole('button', { name: 'Conferma consenso' })).toBeVisible();
        });

        await test.step('Accept account consent and pivot from the encrypted guest copy', async () => {
            const transition = first.getByRole('dialog', { name: 'Crea il tuo account' });
            const confirmConsent = transition.getByRole('button', { name: 'Conferma consenso' });
            await expect(confirmConsent).toBeDisabled();
            await transition.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
            await transition.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
            await transition.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
            await confirmConsent.click();
            await transition.getByRole('button', { name: 'Passa all’account e porta con te i tuoi dati' }).click();
        });

        await test.step('Confirm D1 transfer and verify both profiles', async () => {
            await expect(first.getByRole('button', { name: 'Apri il diario', exact: true })).toHaveCount(0);
            expect(sessions()).toBe(1);
            // The import's receipt and its finalization precede the ordinary
            // automatic archive readiness. Do not retry the transfer or click
            // a manual recovery button to hide an automatic-entry failure.
            await expect(first.getByText('Trasferimento completato')).toBeVisible({ timeout: 30_000 });
            await expect(first.getByRole('navigation', { name: 'Navigazione principale' })).toBeVisible({ timeout: 30_000 });
            await expect(first.getByRole('button', { name: 'Apri il diario', exact: true })).toHaveCount(0);
            await openKindeAccountArchive(first, 'data', 'Biometria');
            await expect(first.getByLabel(/^Altezza/)).toHaveValue('181');
            expect(await readKindeSealedArchive(first, 'guest')).toBeUndefined();
            expect(receipts()).toBe(1);

            await signIn(second);
            await openKindeAccountArchive(second, 'data', 'Biometria');
            await expect(second.getByLabel(/^Altezza/)).toHaveValue('181');
            await openKindeAccountArchive(second, 'training', 'Storico');
            await expect(second.getByText('1 sessione registrata', { exact: true })).toBeVisible();
            expect(receipts()).toBe(1);
        });

    }, { guestTransfer: true });
});

test('P4 leaves an unconfirmed guest transfer, reads the guest diary and completes it after a new login', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, loseOnlineCommitReply, restoreOnlineReceiptReadback, receipts, setSubject }) => {
        await first.bringToFront();
        await continueAsGuestWithLegalConsent(first);
        await first.getByRole('button', { name: 'Dati e statistiche', exact: true }).click();
        await first.getByRole('tab', { name: 'Biometria', exact: true }).click();
        const guestBefore = await readKindeSealedArchive(first, 'guest');
        await first.locator('#biometry-height').fill('181');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(() => readKindeSealedArchive(first, 'guest')).not.toBe(guestBefore);

        await first.locator('.guest-banner').getByRole('button', { name: 'Accedi', exact: true }).click();
        const transition = first.getByRole('dialog', { name: 'Crea il tuo account' });
        await transition.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await transition.getByRole('button', { name: 'Crea un account', exact: true }).click();
        await expect(transition.getByRole('button', { name: 'Conferma consenso' })).toBeVisible({ timeout: 30_000 });
        await acceptHealthConsent(transition);
        loseOnlineCommitReply();
        await transition.getByRole('button', { name: 'Passa all’account e porta con te i tuoi dati' }).click();
        await expect(first.getByText(/Non sappiamo ancora se i dati sono arrivati nell’account/)).toBeVisible({ timeout: 30_000 });
        const frozen = await readKindeSealedArchive(first, 'guest');
        expect(frozen).toBeDefined();

        await first.getByText('Gestione dell’account', { exact: true }).click();
        await first.getByRole('button', { name: 'Esci', exact: true }).click();
        const question = first.locator('.dialog-overlay');
        await expect(question).toContainText('dovrai accedere di nuovo da questo dispositivo');
        await question.getByRole('button', { name: 'Conferma' }).click();
        await expect(first.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
        expect(await readKindeSealedArchive(first, 'guest')).toBe(frozen);

        // The native lock is not reentrant: this once waited for itself forever.
        await first.getByRole('button', { name: /Riapri il diario senza account/ }).click();
        await expect(first.locator('#biometry-height')).toHaveValue('181', { timeout: 20_000 });
        expect(await readKindeSealedArchive(first, 'guest')).toBe(frozen);

        // The server had received the diary: a new login proves it, with no second copy.
        restoreOnlineReceiptReadback();
        const signInAgain = transition.getByRole('button', { name: 'Accedi e riprendi il trasferimento' });
        await expect(transition.getByText(/L’account esiste già/)).toBeVisible();
        setSubject('kp_synthetic_transfer_other_owner');
        await signInAgain.click();
        await expect(transition.getByText(/Hai fatto l’accesso con un altro account/)).toBeVisible({ timeout: 30_000 });
        expect(await readKindeSealedArchive(first, 'guest')).toBe(frozen);
        setSubject('kp_synthetic_user_20261114');
        await signInAgain.click();
        await transition.getByRole('button', { name: 'Passa all’account e porta con te i tuoi dati' }).click({ timeout: 30_000 });
        await expect(first.getByText('Trasferimento completato')).toBeVisible({ timeout: 30_000 });
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('181');
        expect(await readKindeSealedArchive(first, 'guest')).toBeUndefined();
        expect(receipts()).toBe(1);
    }, { guestTransfer: true });
});

test('P4 transfers the guest diary again after a new login when nothing had reached the account', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, receipts }) => {
        await first.bringToFront();
        await continueAsGuestWithLegalConsent(first);
        await first.getByRole('button', { name: 'Dati e statistiche', exact: true }).click();
        await first.getByRole('tab', { name: 'Biometria', exact: true }).click();
        const guestBefore = await readKindeSealedArchive(first, 'guest');
        await first.locator('#biometry-height').fill('181');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(() => readKindeSealedArchive(first, 'guest')).not.toBe(guestBefore);

        await first.locator('.guest-banner').getByRole('button', { name: 'Accedi', exact: true }).click();
        const transition = first.getByRole('dialog', { name: 'Crea il tuo account' });
        await transition.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await transition.getByRole('button', { name: 'Crea un account', exact: true }).click();
        await expect(transition.getByRole('button', { name: 'Conferma consenso' })).toBeVisible({ timeout: 30_000 });
        await acceptHealthConsent(transition);
        await first.route('**/v1/sync/online/commit', route => route.abort());
        await transition.getByRole('button', { name: 'Passa all’account e porta con te i tuoi dati' }).click();
        await expect(first.getByText(/Non sappiamo ancora se i dati sono arrivati nell’account/)).toBeVisible({ timeout: 30_000 });
        const frozen = await readKindeSealedArchive(first, 'guest');
        expect(frozen).toBeDefined();

        await first.getByText('Gestione dell’account', { exact: true }).click();
        await first.getByRole('button', { name: 'Esci', exact: true }).click();
        await first.unroute('**/v1/sync/online/commit');
        const question = first.locator('.dialog-overlay');
        await expect(question).toContainText('dovrai accedere di nuovo da questo dispositivo');
        await question.getByRole('button', { name: 'Conferma' }).click();
        await expect(first.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
        expect(await readKindeSealedArchive(first, 'guest')).toBe(frozen);

        await first.getByRole('button', { name: 'Accedi al tuo account' }).click();
        await first.getByRole('button', { name: 'Trasferisci di nuovo' }).click({ timeout: 30_000 });
        await expect(first.getByText('Trasferimento completato')).toBeVisible({ timeout: 30_000 });
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await expect(first.getByLabel(/^Altezza/)).toHaveValue('181');
        expect(await readKindeSealedArchive(first, 'guest')).toBeUndefined();
        expect(receipts()).toBe(1);
    }, { guestTransfer: true });
});

test('a guest diary left unlinked on the device reopens intact from the entry and from the account', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first }) => {
        const height = first.locator('#biometry-height');
        const save = async (value: string) => {
            const before = await readKindeSealedArchive(first, 'guest');
            await height.fill(value);
            await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
            await expect.poll(() => readKindeSealedArchive(first, 'guest')).not.toBe(before);
        };
        // The browser lost what says whose diary this is, not the diary.
        const unlink = async () => {
            await first.evaluate(() => {
                localStorage.removeItem('logbook_is_guest');
                localStorage.removeItem('logbook_guest_session_id_v1');
            });
            await first.reload();
        };
        await first.bringToFront();
        await continueAsGuestWithLegalConsent(first);
        await first.getByRole('button', { name: 'Dati e statistiche', exact: true }).click();
        await first.getByRole('tab', { name: 'Biometria', exact: true }).click();
        await save('181');

        await unlink();
        const otherTab = await first.context().newPage();
        await otherTab.goto(first.url());
        await expect(otherTab.getByRole('button', { name: 'Continua senza account' })).toBeVisible();
        await first.bringToFront();
        await first.getByRole('button', { name: 'Continua senza account' }).click();
        await expect(height).toHaveValue('181', { timeout: 20_000 });
        // A tab still on the entry reaches the same diary, not a warning.
        await otherTab.bringToFront();
        await otherTab.getByRole('button', { name: 'Continua senza account' }).click();
        await expect(otherTab.locator('#biometry-height')).toHaveValue('181', { timeout: 20_000 });
        await otherTab.close();
        await first.bringToFront();
        await save('182');

        await unlink();
        await first.getByRole('button', { name: 'Accedi al tuo account' }).click();
        await acceptHealthConsent(first);
        await expect(first.getByRole('heading', { name: 'C’è un altro diario su questo dispositivo' })).toBeVisible({ timeout: 30_000 });
        await first.getByRole('button', { name: 'Riapri il diario senza account' }).click();
        await expect(height).toHaveValue('182', { timeout: 20_000 });
        await save('183');

        // Leaving that diary is what gives the account back.
        await first.locator('.guest-banner').getByRole('button', { name: 'Esci', exact: true }).click();
        await first.locator('.dialog-overlay').getByRole('button', { name: 'Conferma' }).click();
        await expect.poll(() => readKindeSealedArchive(first, 'guest')).toBeUndefined();
        await expect(first.locator('.guest-banner')).toHaveCount(0);
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' })).toBeVisible({ timeout: 30_000 });
    });
});

test('P4 opens the verified archive on a new login without replica registration', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, second, additionalDevice, receipts, setSubject }) => {
        const nav = (page: Page) => page.getByRole('navigation', { name: 'Navigazione principale' });
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await first.getByLabel(/^Altezza/).fill('184');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);

        await second.bringToFront();
        await signIn(second);
        await expect(nav(second).getByRole('button', { name: 'Home', exact: true }))
            .toHaveAttribute('aria-current', 'page', { timeout: 30_000 });
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await expect(second.getByLabel(/^Altezza/)).toHaveValue('184');
        expect(receipts()).toBe(1);

        // A later verified login replaces the previous application session.
        await first.bringToFront();
        await first.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(first.getByText('La sessione è terminata. Accedi nuovamente per continuare.')).toBeVisible();
        await expect(nav(first)).toHaveCount(0);

        setSubject('kp_synthetic_no_replicas_other_owner');
        const other = await additionalDevice();
        await other.bringToFront();
        await signIn(other);
        await acceptHealthConsent(other);
        await openKindeAccountArchive(other, 'data', 'Biometria');
        await expect(other.getByLabel(/^Altezza/)).toHaveValue('');
        expect(receipts()).toBe(1);
    });
});

test('P4 Settings offer the personal backup without recovery files or an interrupted-save chooser', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first }) => {
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'home');
        await expect(first.getByRole('button', { name: 'Recupera modifiche' })).toHaveCount(0);
        await first.getByRole('button', { name: 'Apri impostazioni' }).click();
        await first.getByRole('button', { name: /Dati e backup/ }).click();
        await expect(first.getByRole('heading', { name: 'Recupera modifiche interrotte' })).toHaveCount(0);
        await expect(first.getByRole('button', { name: 'Verifica modifiche da recuperare' })).toHaveCount(0);
        await expect(first.getByRole('heading', { name: 'Backup personale' })).toBeVisible();
        await expect(first.getByText(/copia di recupero/i)).toHaveCount(0);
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
        await acceptHealthConsent(first);
        await expect(first.getByRole('navigation', { name: 'Navigazione principale' })
            .getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');
        expect(sessions()).toBe(1);
    }, { guestTransfer: true });
});

// A real storage event from a second same-origin page, not dispatchEvent
// on the account tab. The writer has no application controller or vault.
test('a change from another tab rechecks the diary; trusted re-entry restores navigation and durable workout', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, holdNextForegroundAccess, receipts }) => {
        const writer = await first.context().newPage();
        try {
            await writer.goto(new URL('/appearance.css', first.url()).href);
            await first.bringToFront();
            await signIn(first);
            await acceptHealthConsent(first);
            const nav = first.getByRole('navigation', { name: 'Navigazione principale' });
            await nav.getByRole('button', { name: 'Nutrizione' }).click();
            await first.getByRole('tab', { name: 'Alimenti' }).click();
            const probe = holdNextForegroundAccess();
            try {
                await writer.evaluate(() => localStorage.setItem('logbook:synthetic-lifecycle-test', 'changed'));
                await expect.poll(probe.observed).toBe(true);
                await expect(first.getByRole('status', { name: 'Caricamento del diario' })).toBeVisible();
                await expect(nav).toHaveCount(0);
            } finally { probe.release(); }
            await expect(first.getByRole('tab', { name: 'Alimenti', selected: true })).toBeVisible();
            expect(receipts()).toBe(0);

            // The workout is kept on this device: the foreground boundary closes
            // the diary around it and never stops its timer.
            await nav.getByRole('button', { name: 'Allenamento', exact: true }).click();
            const workout = first.getByRole('region', { name: 'Allenamento account', exact: true });
            await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
            await workout.getByRole('button', { name: 'Energia: 4 su 5' }).click();
            await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
            await workout.getByRole('button', { name: 'Avvia recupero', exact: true }).click();
            await expect(workout.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();
            const elapsed = async () => {
                const value = await workout.getByLabel('Tempo di recupero', { exact: true }).textContent();
                const [minutes, seconds, hundredths] = value?.trim().split(':').map(Number) ?? [];
                return minutes * 60 + seconds + hundredths / 100;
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
                    // Only the bar stays around the workout: the diary itself is closed.
                    await expect(first.getByRole('tab', { name: 'Sessione' })).toHaveCount(0);
                    await expect(nav).toHaveCount(1);
                    await expect(workout).toBeVisible();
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
            await expect(workout.getByRole('button', { name: 'Chiudi e conserva seduta' })).toHaveCount(0);
            await reenter();
            await expect(workout.getByRole('button', { name: 'Riprendi allenamento' })).toHaveCount(0);
            await expect(workout.getByLabel('Acqua bevuta (litri)')).toHaveValue('1.5');
            expect(receipts()).toBe(0);
        } finally { await writer.close(); }
    });
});


test('account Settings preserve focus and diary navigation across narrow and desktop viewports', async ({ browser }) => {
    test.setTimeout(90_000);
    await withKindeHostedPwa(browser, async ({ first, receipts }) => {
        await signIn(first);
        await acceptHealthConsent(first);
        await openKindeAccountArchive(first, 'home');
        const nav = first.getByRole('navigation', { name: 'Navigazione principale' });
        const settings = first.locator('#view-settings');
        const noOverflow = async () => {
            expect(await first.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
        };
        for (const viewport of [
            { width: 320, height: 568 },
            { width: 1280, height: 900 },
        ] as const) {
            await first.setViewportSize(viewport);
            await first.getByRole('button', { name: 'Apri impostazioni' }).click();
            const application = settings.getByRole('button', { name: /Applicazione/ });
            await application.click();
            await expect(settings.getByRole('heading', { name: 'Applicazione', level: 1 })).toBeFocused();
            await noOverflow();
            await settings.getByRole('button', { name: 'Torna alle impostazioni' }).click();
            await expect(application).toBeFocused();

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
            await noOverflow();
        }
        expect(receipts()).toBe(0);
    });
});

test('P4 confirms account deletion on the requesting device only after terminal erasure', async ({ browser }) => {
    test.setTimeout(120_000);
    await withKindeHostedPwa(browser, async ({ first, second, receipts, finishAccountErasure }) => {
        await first.bringToFront();
        await signIn(first);
        await acceptHealthConsent(first);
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
        await first.getByText('Eliminazione dell’account', { exact: true }).click();
        await first.getByRole('checkbox', { name: 'Confermo di voler eliminare definitivamente l’account e i dati del diario.' }).check();
        const retained = await readKindeSealedArchive(first, owner);
        const otherRetained = await readKindeSealedArchive(second, owner);
        expect(retained).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
        expect(otherRetained).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
        const authorization = first.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/kinde/deletion/start');
        const confirmation = first.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/kinde/deletion/callback');
        await first.getByRole('button', { name: 'Accedi di nuovo ed elimina l’account' }).click();
        const started = await authorization;
        if (started.status() !== 200) {
            const error = (await started.json()).error;
            throw new Error('Deletion authorization failed (' + started.status() + ', ' + error + ')');
        }
        expect((await confirmation).status()).toBe(200);
        await first.getByRole('link', { name: 'Torna a TheLogBook' }).click();

        const verify = first.getByRole('button', { name: 'Controlla lo stato dell’eliminazione' });
        await first.getByText('Stato dell’eliminazione', { exact: true }).click();
        await verify.click();
        await expect(first.getByRole('status').filter({ hasText: /eliminazione dell.account è in corso/ })).toBeVisible();
        expect(await readKindeSealedArchive(first, owner)).toBe(retained);
        expect(receipts()).toBe(1);

        await finishAccountErasure();
        expect(receipts()).toBe(0);
        await verify.click();
        await expect(first.getByRole('status').filter({ hasText: 'I dati sono stati eliminati anche da questo dispositivo.' })).toBeVisible();
        expect(await readKindeSealedArchive(first, owner)).toBeUndefined();
        expect(await readKindeSealedArchive(second, owner)).toBe(otherRetained);
        await second.reload();
        await expect(second.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
        await expect(second.getByRole('navigation', { name: 'Navigazione principale' })).toHaveCount(0);
        expect(await readKindeSealedArchive(second, owner)).toBe(otherRetained);
    }, { accountDeletion: true });
});
