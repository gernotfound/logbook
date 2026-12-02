import { expect, test, type Page } from '../fixtures';
import { withKindeHostedPwa } from './kindeHostedFixture';
import { openKindeAccountArchive } from './kindeReplicaFixture';

async function signIn(page: Page) {
    const [start, callback] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/kinde/start', { timeout: 15_000 }),
        page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/kinde/callback', { timeout: 15_000 }),
        page.getByRole('button', { name: 'Accedi con Kinde' }).click(),
    ]);
    expect(start.status()).toBe(303);
    expect(callback.status()).toBe(303);
    await expect(page.getByText('Identità e consenso verificati.', { exact: true })
        .or(page.getByRole('button', { name: 'Conferma consenso' }))).toBeVisible();
    const cookies = await page.context().cookies(page.url());
    expect(cookies.find(cookie => cookie.name === '__Host-logbook_session')).toMatchObject({
        httpOnly: true, secure: true, sameSite: 'Lax',
    });
}

test('the PWA account uses Kinde OAuth, requires consent and syncs verified fitness data to a second browser', async ({ browser }) => {
    test.setTimeout(60_000);
    await withKindeHostedPwa(browser, async ({ first, second, sessions, tokenExchanges, receipts }) => {
        await expect(first.getByRole('heading', { name: 'TheLogBook', level: 1 })).toBeVisible();
        await expect(first.getByRole('button', { name: /Continua senza account/ })).toBeVisible();
        expect(sessions()).toBe(0);
        await signIn(first);
        expect(tokenExchanges()).toBe(1);
        expect(sessions()).toBe(1);

        const confirm = first.getByRole('button', { name: 'Conferma consenso' });
        await expect(confirm).toBeDisabled();
        await expect(first.getByRole('button', { name: 'Apri archivio account' })).toHaveCount(0);
        await first.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
        await first.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
        await first.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
        await confirm.click();
        await openKindeAccountArchive(first, 'data', 'Biometria');
        await first.getByLabel(/^Altezza/).fill('184');
        await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
        await expect.poll(receipts).toBe(1);

        await signIn(second);
        expect(tokenExchanges()).toBe(2);
        expect(sessions()).toBe(2);
        await expect(second.getByRole('button', { name: 'Conferma consenso' })).toHaveCount(0);
        await openKindeAccountArchive(second, 'data', 'Biometria');
        await expect(second.getByLabel(/^Altezza/)).toHaveValue('184');
        expect(receipts()).toBe(1);
    });
});
