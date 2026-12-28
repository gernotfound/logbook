import { chromium } from '@playwright/test';
import { expect, test } from '../fixtures';
import { withKindeHostedPwa } from '../account/kindeHostedFixture';
import { acceptHealthConsent, signIn } from '../account/kindePwaAccountFlow';
import { openKindeAccountArchive } from '../account/kindeReplicaFixture';

test('an account workout starts, survives restarts and ends without the network, then is saved once', async () => {
    test.setTimeout(120_000);
    const previous = process.env.LOGBOOK_E2E_P4_PREVIOUS_URL;
    const next = process.env.LOGBOOK_E2E_P4_NEXT_URL;
    if (!previous || !next) throw new Error('The real account PWA build is mandatory');
    // TLS trust is restricted to this loopback synthetic fixture.
    const browser = await chromium.launch({ args: ['--ignore-certificate-errors'] });
    try {
        await withKindeHostedPwa(browser, async ({ first, receipts }) => {
            await first.bringToFront();
            await expect.poll(() => first.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state),
                { timeout: 15_000 }).toBe('activated');
            await first.reload();
            await first.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
            await signIn(first);
            await acceptHealthConsent(first);
            await openKindeAccountArchive(first, 'training', 'Esercizi');
            await first.getByRole('button', { name: 'Crea esercizio' }).click();
            await first.getByRole('textbox', { name: 'Nome esercizio' }).fill('Panca sintetica');
            await first.getByRole('region', { name: 'Modulo esercizio account' }).getByRole('button', { name: 'Salva', exact: true }).click();
            await expect.poll(receipts).toBe(1);
            await openKindeAccountArchive(first, 'training', 'Sessione');
            const workout = first.getByRole('region', { name: 'Allenamento account', exact: true });
            await expect(workout.getByRole('button', { name: 'Allenamento libero', exact: true })).toBeVisible();

            // In the gym, with no connection from the first screen on.
            await first.context().setOffline(true);
            await first.reload();
            await expect(first.getByText(/^Senza rete\. L’allenamento funziona/)).toBeVisible();
            await workout.getByRole('button', { name: 'Allenamento libero', exact: true }).click();
            await workout.getByRole('button', { name: 'Inizia allenamento', exact: true }).click();
            await workout.getByPlaceholder('Cerca esercizio per nome...').fill('Panca');
            await workout.getByRole('option').first().click();
            const card = workout.getByRole('button', { name: /Panca/ }).first();
            await card.click();
            await workout.getByPlaceholder('Kg', { exact: true }).fill('62.5');
            await workout.getByPlaceholder('Reps', { exact: true }).fill('9');
            await workout.getByRole('button', { name: 'Avvia recupero', exact: true }).click();

            await first.reload();
            await expect(workout.getByRole('button', { name: 'Pausa recupero' })).toBeVisible();
            await card.click();
            await expect(workout.getByPlaceholder('Kg', { exact: true })).toHaveValue('62.5');
            await expect(workout.getByPlaceholder('Reps', { exact: true })).toHaveValue('9');
            await workout.getByRole('button', { name: 'Termina allenamento', exact: true }).click();
            await workout.getByRole('button', { name: 'Umore: 4 su 5' }).click();
            await workout.getByRole('button', { name: 'Salva e termina', exact: true }).click();
            await expect(workout.getByRole('dialog').getByText(/non ancora salvato online/)).toBeVisible();

            await first.reload();
            await expect(workout.getByText(/non ancora salvato online/)).toBeVisible();
            expect(receipts()).toBe(1);
            await first.context().setOffline(false);
            await expect.poll(receipts, { timeout: 15_000 }).toBe(2);
            await openKindeAccountArchive(first, 'training', 'Storico');
            await expect(first.getByText('1 sessione registrata', { exact: true })).toBeVisible();
            expect(receipts()).toBe(2);
        }, { pwaBuilds: { previous, next } });
    } finally { await browser.close(); }
});
