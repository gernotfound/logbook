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
        || (prepareRenewedDevice && await page.getByRole('region', { name: 'Preparazione del nuovo diario' }).isVisible())
    , { timeout: 30_000 }).toBe(true);
    const cookies = await page.context().cookies(page.url());
    expect(cookies.find(cookie => cookie.name === '__Host-logbook_session')).toMatchObject({
        httpOnly: true, secure: true, sameSite: 'Lax',
    });
}

/** Everything the account left on this device, apart from technical markers. */
function accountRemains(page: Page): Promise<string[]> {
    return page.evaluate(async () => {
        const request = indexedDB.open('keyval-store');
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
            request.onsuccess = () => { resolve(request.result); };
            request.onerror = () => { reject(request.error); };
        });
        const keys = database.transaction('keyval').objectStore('keyval').getAllKeys();
        const records = await new Promise<string[]>((resolve, reject) => {
            keys.onsuccess = () => { resolve(keys.result.map(String)); };
            keys.onerror = () => { reject(keys.error); };
        });
        database.close();
        return [...records, ...Object.keys(localStorage)].filter(key => key.includes('user:k_')
            && !key.startsWith('logbook:local-purge-fence:') && !key.endsWith(':health-consent-generation'));
    });
}

/** `unsaved`: the app has something to lose and asks before leaving. */
export async function signOutFromArchive(page: Page, unsaved = false) {
    await page.getByRole('navigation', { name: 'Navigazione principale' })
        .getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('button', { name: 'Apri impostazioni' }).click();
    await page.getByRole('button', { name: /Account e accesso/ }).click();
    const account = page.getByRole('region', { name: 'Account e accesso', exact: true });
    await expect(account.getByRole('region', { name: 'Zona pericolosa' })).toBeVisible();
    expect(await accountRemains(page)).not.toEqual([]);
    await account.getByRole('button', { name: 'Esci' }).click();
    if (unsaved) {
        const question = page.locator('.dialog-overlay');
        await expect(question).toContainText('modifiche non ancora salvate online');
        await question.getByRole('button', { name: 'Annulla' }).click();
        await expect(account).toBeVisible();
        await account.getByRole('button', { name: 'Esci' }).click();
        await question.getByRole('button', { name: 'Conferma' }).click();
    }
    await expect(page.getByText('Sei uscito. I dati dell’account sono stati eliminati da questo dispositivo.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
    expect(await accountRemains(page)).toEqual([]);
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
