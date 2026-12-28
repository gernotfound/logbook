import { expect, test } from '../fixtures';
import { mountKindePlanning, openKindeAccountArchive, withKindeReplicaDevices } from './kindeReplicaFixture';

test('records a trusted candidate interaction once per session across identity refreshes', async ({ browser }) => {
    await withKindeReplicaDevices(browser, async ({ first, receipts, renewFirstSession }) => {
        const requests: string[] = [];
        const activity = '/v1/account/activity';
        first.on('request', request => {
            if (new URL(request.url()).pathname === activity) requests.push(request.postData() ?? '');
        });
        await first.bringToFront();
        await mountKindePlanning(first);
        const ready = first.getByRole('button', { name: 'Apri il diario', exact: true });
        const heading = first.getByRole('heading', { name: 'Il tuo account', level: 2 });
        await expect(ready).toBeVisible();

        const refresh = async () => {
            const response = first.waitForResponse(response => response.url().endsWith('/v1/consent/status'));
            await first.evaluate(() => window.dispatchEvent(new Event('online')));
            expect((await response).status()).toBe(200);
            await expect(ready).toBeVisible();
        };
        await heading.dispatchEvent('click');
        await refresh();
        expect(requests).toEqual([]);

        const observe = async () => {
            const response = first.waitForResponse(response => response.url().endsWith(activity));
            await heading.click();
            const receipt = await response;
            expect(receipt.status()).toBe(200);
            return receipt.json();
        };
        expect(await observe()).toEqual({ outcome: 'recorded' });
        // A failed foreground consent proof hides the diary. Recovery of
        // the same session must preserve its cooldown after the unavailable view.
        const failedProbe = first.waitForEvent('requestfailed', {
            predicate: request => new URL(request.url()).pathname === '/v1/consent/status',
        });
        await first.route('**/v1/consent/status', route => route.abort(), { times: 1 });
        await first.evaluate(() => window.dispatchEvent(new Event('online')));
        expect((await failedProbe).method()).toBe('POST');
        await expect(first.getByRole('button', { name: 'Riprova la verifica' })).toBeVisible();
        await refresh();
        await heading.click();
        expect(requests).toEqual(['{}']);

        // Open the real React fitness lifecycle (not the bare realm fixture).
        // A cookie replacement with the same UID must invalidate the mounted
        // plaintext view before a new account observer authorizes it again.
        await openKindeAccountArchive(first, 'home');
        await expect(first.locator('.kinde-candidate-app')).toBeVisible();
        const receiptsBeforeRotation = receipts();

        // Replace both host cookies without reloading React. Even the same UID
        // has a fresh session and must not inherit the previous cooldown.
        await renewFirstSession();
        await expect(first.locator('.kinde-candidate-app')).toHaveCount(0);
        expect(receipts()).toBe(receiptsBeforeRotation);
        // The rotation starts its own check: an event during it is covered by
        // that read and sends no further request for refresh() to observe.
        await expect(ready).toBeVisible();
        await refresh();
        expect(await observe()).toEqual({ outcome: 'observed' });
        expect(requests).toEqual(['{}', '{}']);
    }, { planningUi: true, foregroundActivity: true });
});
