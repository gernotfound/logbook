import { chromium } from '@playwright/test';
import { expect, test, type Page } from '../fixtures';
import { withKindeHostedPwa } from '../account/kindeHostedFixture';
import { openKindeAccountArchive, readKindeSealedArchive } from '../account/kindeReplicaFixture';

function builds() {
    const previous = process.env.LOGBOOK_E2E_P4_PREVIOUS_URL;
    const next = process.env.LOGBOOK_E2E_P4_NEXT_URL;
    const previousVersion = process.env.LOGBOOK_E2E_P4_PREVIOUS_VERSION;
    const nextVersion = process.env.LOGBOOK_E2E_P4_NEXT_VERSION;
    if (!previous || !next || !previousVersion || !nextVersion || previous === next || previousVersion === nextVersion) {
        throw new Error('Both real Protocol 4 builds are mandatory');
    }
    return { previous, next, previousVersion, nextVersion };
}

async function startAccount(page: Page) {
    await page.bringToFront();
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state),
        { timeout: 15_000 }).toBe('activated');
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    await page.getByRole('button', { name: 'Accedi al tuo account' }).click();
    await page.getByRole('checkbox', { name: /almeno 18 anni/ }).check();
    await page.getByRole('checkbox', { name: /accetto i Termini e Condizioni/ }).check();
    await page.getByRole('checkbox', { name: /Acconsento esplicitamente/ }).check();
    await page.getByRole('button', { name: 'Conferma consenso' }).click();
    await openKindeAccountArchive(page, 'data', 'Biometria');
}

const release = (page: Page) => page.locator('meta[name="logbook-release"]').getAttribute('content');
const appEntry = (page: Page) => page.locator('script[type="module"][src^="/assets/"]').getAttribute('src');
const drafts = (page: Page) => page.evaluate(() => Object.fromEntries(Object.keys(localStorage)
    .filter(key => key.startsWith('logbook:v2:user:') && /:sealed:draft_(?:profile|custom_food|supplements)$/.test(key))
    .sort().map(key => [key, localStorage.getItem(key)])));
async function stageUpdate(page: Page, switchBuild: () => void) {
    switchBuild();
    await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        if (!registration) throw new Error('Missing original PWA worker');
        await registration.update();
    });
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state),
        { timeout: 15_000 }).toBe('installed');
    await expect(page.getByRole('button', { name: 'Aggiorna applicazione', exact: true })).toBeVisible();
}
async function updated(page: Page, previousEntry: string | null, nextVersion: string) {
    await expect.poll(() => release(page)).toMatch(new RegExp('^' + nextVersion.replaceAll('.', '\\.') + ' '));
    await expect.poll(() => appEntry(page)).not.toBe(previousEntry);
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
}

test('real P4 PWA update preserves unsaved editor ciphertext and blocks an unverifiable reload', async ({ browser, browserName }) => {
    test.setTimeout(150_000);
    const pwa = builds();
    // TLS trust is restricted to this loopback synthetic fixture.
    const launched = browserName === 'chromium' ? await chromium.launch({ args: ['--ignore-certificate-errors'] }) : null;
    try {
        await withKindeHostedPwa(launched ?? browser, async ({ first, receipts, onlineActivationReceipts, switchPwaBuild }) => {
            await startAccount(first);
            expect(await release(first)).toContain(pwa.previousVersion + ' ');
            expect(onlineActivationReceipts()).toBe(1);
            const originalEntry = await appEntry(first);
            expect(originalEntry).toMatch(/^\/assets\/.+\.js$/);
            await first.getByLabel(/^Altezza/).fill('184');
            await openKindeAccountArchive(first, 'nutrition', 'Alimenti');
            await first.getByRole('button', { name: 'Crea alimento', exact: true }).click();
            await first.getByLabel('Nome alimento *').fill('Alimento prima del nuovo worker');
            await first.getByLabel('Pro (g)', { exact: true }).fill('5');
            const sealed = await drafts(first);
            expect(Object.keys(sealed)).toHaveLength(2);
            expect(Object.values(sealed).every(value => value?.startsWith('tlb-sealed:v1:'))).toBe(true);
            expect(JSON.stringify(sealed)).not.toContain('Alimento prima del nuovo worker');
            expect(receipts()).toBe(0);
            await stageUpdate(first, switchPwaBuild);
            // The archive remains readable, but the currently displayed form
            // has lost its exact durable copy. This alone must stop activation.
            const foodKey = Object.keys(sealed).find(key => key.endsWith(':sealed:draft_custom_food'));
            if (!foodKey || !sealed[foodKey]) throw new Error('Missing food draft witness');
            await first.evaluate(key => localStorage.removeItem(key), foodKey);
            await first.getByRole('button', { name: 'Aggiorna applicazione', exact: true }).click();
            await expect(first.locator('.reload-prompt-toast p[role="alert"]')).toContainText('Impossibile salvare tutte le bozze');
            expect(await release(first)).toContain(pwa.previousVersion + ' ');
            expect(await first.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state)).toBe('installed');
            expect(await first.evaluate(key => localStorage.getItem(key), foodKey)).toBeNull();
            expect(receipts()).toBe(0);
            await first.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key: foodKey, raw: sealed[foodKey] });
            expect(await drafts(first)).toEqual(sealed);
            // Target the archive itself, not the independent device wrapping
            // key (whose read failure is deliberately translated to a user error).
            const ownerKey = Object.keys(sealed)[0].split(':sealed:')[0];
            expect(ownerKey).toMatch(/^logbook:v2:user:k_[A-Za-z0-9_-]{43}$/);
            await first.evaluate(key => {
                const original = IDBObjectStore.prototype.get;
                const probe = window as Window & { restoreP4Read?: () => void; p4ArchiveReadFailures?: number };
                probe.p4ArchiveReadFailures = 0;
                probe.restoreP4Read = () => { IDBObjectStore.prototype.get = original; };
                IDBObjectStore.prototype.get = function(query: IDBValidKey | IDBKeyRange) {
                    if (this.name === 'keyval' && this.transaction.mode === 'readonly' && query === key) {
                        probe.p4ArchiveReadFailures = (probe.p4ArchiveReadFailures ?? 0) + 1;
                        throw new DOMException('Synthetic P4 IndexedDB read failure', 'UnknownError');
                    }
                    return original.call(this, query);
                };
            }, ownerKey);
            await first.getByRole('button', { name: 'Riprova aggiornamento', exact: true }).click();
            await expect(first.locator('.reload-prompt-toast p[role="alert"]')).toContainText('Synthetic P4 IndexedDB read failure');
            expect(await first.evaluate(() => (window as Window & { p4ArchiveReadFailures?: number }).p4ArchiveReadFailures)).toBeGreaterThan(0);
            expect(await release(first)).toContain(pwa.previousVersion + ' ');
            expect(await drafts(first)).toEqual(sealed);
            expect(receipts()).toBe(0);
            expect(await first.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state)).toBe('installed');
            await first.evaluate(() => {
                const restore = (window as Window & { restoreP4Read?: () => void }).restoreP4Read;
                if (!restore) throw new Error('Missing fault restoration');
                restore();
            });
            await first.getByRole('button', { name: 'Riprova aggiornamento', exact: true }).click();
            await updated(first, originalEntry, pwa.nextVersion);
            await openKindeAccountArchive(first, 'data', 'Biometria');
            await expect(first.getByLabel(/^Altezza/)).toHaveValue('184');
            await openKindeAccountArchive(first, 'nutrition', 'Alimenti');
            await expect(first.getByLabel('Nome alimento *')).toHaveValue('Alimento prima del nuovo worker');
            await expect(first.getByLabel('Pro (g)', { exact: true })).toHaveValue('5');
            expect(await drafts(first)).toEqual(sealed);
            expect(receipts()).toBe(0);
            await first.getByLabel('Carbo (g)', { exact: true }).fill('20');
            await first.getByLabel('Grassi (g)', { exact: true }).fill('0');
            await first.getByRole('button', { name: 'Salva alimento', exact: true }).click();
            await expect.poll(receipts).toBe(1);
            await openKindeAccountArchive(first, 'data', 'Biometria');
            await expect(first.getByLabel(/^Altezza/)).toHaveValue('184');
            await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
            await expect.poll(receipts).toBe(2);
            await expect.poll(() => drafts(first)).toEqual({});
            expect(onlineActivationReceipts()).toBe(1);
        }, { pwaBuilds: pwa });
    } finally { await launched?.close(); }
});

test('real P4 PWA update reconciles a committed lost ACK without resending or clearing other drafts', async ({ browser, browserName }) => {
    test.setTimeout(150_000);
    const pwa = builds();
    const launched = browserName === 'chromium' ? await chromium.launch({ args: ['--ignore-certificate-errors'] }) : null;
    try {
        await withKindeHostedPwa(launched ?? browser, async ({
            first, receipts, onlineActivationReceipts, switchPwaBuild,
            loseOnlineCommitReply, restoreOnlineReceiptReadback, onlineCommitRequests,
        }) => {
            await startAccount(first);
            const originalEntry = await appEntry(first);
            const owner = await first.evaluate(() => {
                const suffix = ':secure-vault-control';
                return Object.keys(localStorage).find(key => key.startsWith('logbook:v2:user:k_') && key.endsWith(suffix))
                    ?.slice('logbook:v2:'.length, -suffix.length);
            });
            if (!owner) throw new Error('Missing verified owner vault');
            await openKindeAccountArchive(first, 'nutrition', 'Integratori');
            await first.getByRole('button', { name: /Nuovo integratore/ }).click();
            await first.getByLabel('Nome integratore').fill('Scheda non confermata');
            await first.getByLabel('Dose singola (opzionale)').fill('2');
            const supplement = await drafts(first);
            expect(Object.keys(supplement)).toHaveLength(1);
            await openKindeAccountArchive(first, 'data', 'Biometria');
            await first.getByLabel(/^Altezza/).fill('186');
            loseOnlineCommitReply();
            await first.getByRole('button', { name: 'Salva profilo biometrico' }).click();
            await expect(first.getByText(/^Salvataggio non riuscito/)).toBeVisible();
            expect(receipts()).toBe(1);
            expect(onlineCommitRequests).toHaveLength(1);
            const pending = await readKindeSealedArchive(first, owner);
            expect(pending).toEqual(expect.stringMatching(/^tlb-sealed:v1:/));
            const sealed = await drafts(first);
            expect(Object.keys(sealed)).toHaveLength(2);
            await stageUpdate(first, switchPwaBuild);
            expect(await readKindeSealedArchive(first, owner)).toBe(pending);
            expect(await drafts(first)).toEqual(sealed);
            restoreOnlineReceiptReadback();
            await first.getByRole('button', { name: 'Aggiorna applicazione', exact: true }).click();
            await updated(first, originalEntry, pwa.nextVersion);
            await openKindeAccountArchive(first, 'data', 'Biometria');
            await expect(first.getByLabel(/^Altezza/)).toHaveValue('186');
            await expect.poll(() => drafts(first)).toEqual(supplement);
            expect(onlineCommitRequests).toHaveLength(1);
            expect(receipts()).toBe(1);
            await openKindeAccountArchive(first, 'nutrition', 'Integratori');
            await expect(first.getByLabel('Nome integratore')).toHaveValue('Scheda non confermata');
            await expect(first.getByLabel('Dose singola (opzionale)')).toHaveValue('2');
            expect(await drafts(first)).toEqual(supplement);
            expect(receipts()).toBe(1);
            expect(onlineActivationReceipts()).toBe(1);
        }, { pwaBuilds: pwa });
    } finally { await launched?.close(); }
});

/** Keep the replacement installed but not activated, as a slow device does. */
async function holdActivation(page: Page) {
    await page.evaluate(() => {
        const original = ServiceWorker.prototype.postMessage;
        const probe = window as Window & { activationRequested?: boolean; releaseActivation?: () => void };
        ServiceWorker.prototype.postMessage = function(this: ServiceWorker, message: unknown, options?: unknown) {
            const send = () => { Reflect.apply(original, this, [message, options]); };
            if ((message as { type?: string }).type !== 'SKIP_WAITING') { send(); return; }
            probe.activationRequested = true;
            probe.releaseActivation = () => { ServiceWorker.prototype.postMessage = original; send(); };
        } as typeof original;
    });
}
const activationRequested = (page: Page) => page.evaluate(() =>
    (window as Window & { activationRequested?: boolean }).activationRequested === true);
const releaseActivation = (page: Page) => page.evaluate(() =>
    (window as Window & { releaseActivation?: () => void }).releaseActivation!());

for (const moment of ['opens for the first time', 'reopens after the device resumes'] as const) {
    test(`real P4 PWA update completes at the first attempt when the diary ${moment} meanwhile`, async ({ browser, browserName }) => {
        test.setTimeout(90_000);
        const pwa = builds();
        const launched = browserName === 'chromium' ? await chromium.launch({ args: ['--ignore-certificate-errors'] }) : null;
        try {
            await withKindeHostedPwa(launched ?? browser, async ({ first, receipts, switchPwaBuild, holdNextForegroundAccess }) => {
                await startAccount(first);
                await first.getByLabel(/^Altezza/).fill('184');
                const sealed = await drafts(first);
                expect(Object.keys(sealed)).toHaveLength(1);
                const originalEntry = await appEntry(first);
                await stageUpdate(first, switchPwaBuild);
                const navigation = first.getByRole('navigation', { name: 'Navigazione principale' });
                const update = first.getByRole('button', { name: 'Aggiorna applicazione', exact: true });
                const access = holdNextForegroundAccess();
                try {
                    if (moment === 'opens for the first time') {
                        await first.reload();
                        await expect.poll(access.observed).toBe(true);
                        await expect(navigation).toHaveCount(0);
                    }
                    await holdActivation(first);
                    await update.click();
                    await expect.poll(() => activationRequested(first)).toBe(true);
                    if (moment !== 'opens for the first time') {
                        await first.evaluate(() => document.dispatchEvent(new Event('resume')));
                        await expect.poll(access.observed).toBe(true);
                        await expect(navigation).toHaveCount(0);
                    }
                } finally { access.release(); }
                await expect(navigation).toBeVisible();
                await releaseActivation(first);
                await updated(first, originalEntry, pwa.nextVersion);
                await openKindeAccountArchive(first, 'data', 'Biometria');
                await expect(first.getByLabel(/^Altezza/)).toHaveValue('184');
                expect(await drafts(first)).toEqual(sealed);
                expect(receipts()).toBe(0);
            }, { pwaBuilds: pwa });
        } finally { await launched?.close(); }
    });
}
