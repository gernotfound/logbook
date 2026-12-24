import type { Locator } from '@playwright/test';
import { expect, type Page } from '../fixtures';

type ConsentRoot = Page | Locator;

export async function signIn(page: Page, prepareRenewedDevice = false) {
    await page.getByRole('button', { name: 'Accedi al tuo account' }).click();
    // The whole hosted journey and the first verified archive opening, not a
    // single assertion: same bound as openKindeAccountArchive.
    await expect.poll(async () =>
        await page.getByText('Identità e consenso verificati.', { exact: true }).isVisible()
        || await page.getByRole('button', { name: 'Conferma consenso' }).isVisible()
        // After revocation the renewed form stays behind this button, so a
        // successful sign-in lands here instead of on "Conferma consenso".
        || await page.getByRole('button', { name: 'Ridai il consenso sanitario' }).isVisible()
        || await page.getByRole('navigation', { name: 'Navigazione principale' }).isVisible()
        || (prepareRenewedDevice && await page.getByRole('region', { name: 'Preparazione nuovo archivio' }).isVisible())
    , { timeout: 30_000 }).toBe(true);
    const cookies = await page.context().cookies(page.url());
    expect(cookies.find(cookie => cookie.name === '__Host-logbook_session')).toMatchObject({
        httpOnly: true, secure: true, sameSite: 'Lax',
    });
}

export async function signOutFromArchive(page: Page) {
    await page.getByRole('navigation', { name: 'Navigazione principale' })
        .getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('button', { name: 'Apri impostazioni' }).click();
    await page.getByRole('button', { name: /Account e accesso/ }).click();
    const account = page.getByRole('region', { name: 'Account e accesso', exact: true });
    await expect(account.getByRole('region', { name: 'Zona pericolosa' })).toBeVisible();
    await account.getByRole('button', { name: 'Esci' }).click();
    await expect(page.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
}

export async function acceptHealthConsent(root: ConsentRoot) {
    await root.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
    await root.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
    await root.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
    await root.getByRole('button', { name: 'Conferma consenso' }).click();
}

export function sealedSlotValues(page: Page, suffix: string): Promise<(string | null)[]> {
    return page.evaluate(key => Object.keys(localStorage)
        .filter(name => name.endsWith(key))
        .map(name => localStorage.getItem(name)), suffix);
}

export function sealedSlotValue(page: Page, suffix: string): Promise<string | null> {
    return page.evaluate(key => {
        const found = Object.keys(localStorage).find(name => name.endsWith(key));
        return found ? localStorage.getItem(found) : null;
    }, suffix);
}
