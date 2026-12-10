import { expect, test, type Page } from '../fixtures';
import { continueAsGuestWithLegalConsent } from '../guest-onboarding';

test.use({ viewport: { width: 320, height: 850 } });

// A canonical 401 models the real, unauthenticated D1 route in the local
// preview. Do not grant an owner or make calls to external Kinde/Firebase.
async function signedOutKinde(page: Page) {
  await page.route('**/api/auth/session', route => route.fulfill({
    status: 401,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify({ error: 'unauthorized' }),
  }));
}

test('application brand is the only H1 above the Kinde account card in both themes', async ({ page }) => {
  await signedOutKinde(page);
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/');
    const title = page.getByRole('heading', { name: 'TheLogBook', exact: true, level: 1 });
    const card = page.locator('#auth-kinde-entry');
    await expect(title).toBeVisible();
    await expect(title).toHaveCSS('font-size', '40px');
    await expect(card).toBeVisible();
    await expect(card.getByRole('heading', { name: 'Il tuo diario fitness', level: 2 })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    const brandBox = await title.boundingBox();
    const cardBox = await card.boundingBox();
    expect(brandBox).not.toBeNull();
    expect(cardBox).not.toBeNull();
    expect(cardBox!.y - (brandBox!.y + brandBox!.height)).toBeGreaterThanOrEqual(32);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(card).toBeVisible();
    await page.setViewportSize({ width: 320, height: 850 });
  }
});

test('hosted sign-in and guest action retain safe responsive hierarchy', async ({ page }) => {
  await signedOutKinde(page);
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
      await page.setViewportSize(viewport);
      await page.goto('/');
      const overlay = page.locator('#auth-overlay.auth-entry-overlay');
      const title = overlay.getByRole('heading', { name: 'TheLogBook', exact: true });
      const card = page.locator('#auth-kinde-entry');
      const guestAction = card.getByRole('button', { name: /Continua senza account/ });
      const primaryAction = card.getByRole('button', { name: 'Accedi al tuo account' });
      await expect(primaryAction).toBeVisible();
      await expect(card.getByRole('group', { name: 'Tipo di accesso' })).toBeVisible();
      await expect(guestAction).toBeVisible();
      const legalNav = card.getByRole('navigation', { name: 'Documenti legali' });
      await expect(legalNav.getByRole('link', { name: 'Informativa sulla privacy' })).toHaveAttribute('href', '/privacy');
      await expect(legalNav.getByRole('link', { name: 'Termini e condizioni' })).toHaveAttribute('href', '/terms');
      const spacing = await card.evaluate(element => {
        const guest = element.querySelector('.auth-guest-action')!.getBoundingClientRect();
        const install = element.querySelector('.auth-install-entry')?.getBoundingClientRect();
        const nav = element.querySelector('.auth-legal-links')!.getBoundingClientRect();
        const link = element.querySelector('.auth-legal-links a')!.getBoundingClientRect();
        return {
          hasInstall: Boolean(install),
          afterGuest: (install ?? nav).top - guest.bottom,
          beforeLegal: install ? nav.top - install.bottom : nav.top - guest.bottom,
          beforeLink: link.top - nav.top,
        };
      });
      expect(spacing.afterGuest).toBeGreaterThanOrEqual(spacing.hasInstall ? 22 : 30);
      expect(spacing.beforeLegal).toBeGreaterThanOrEqual(22);
      expect(spacing.beforeLink).toBeGreaterThanOrEqual(20);
      const primaryBounds = await primaryAction.boundingBox();
      const guestBounds = await guestAction.boundingBox();
      expect(primaryBounds).not.toBeNull();
      expect(guestBounds).not.toBeNull();
      expect(primaryBounds!.height).toBeGreaterThanOrEqual(44);
      expect(guestBounds!.height).toBeGreaterThanOrEqual(44);
      expect(guestBounds!.y - (primaryBounds!.y + primaryBounds!.height)).toBeGreaterThanOrEqual(8);
      const brandBox = await title.boundingBox();
      const cardBox = await card.boundingBox();
      expect(brandBox).not.toBeNull();
      expect(cardBox).not.toBeNull();
      expect(cardBox!.y - (brandBox!.y + brandBox!.height)).toBeGreaterThanOrEqual(32);
      const cardTop = cardBox!.y;
      await card.getByRole('button', { name: 'Registrati', exact: true }).click();
      await expect(card.getByRole('button', { name: 'Crea account' })).toBeVisible();
      expect((await card.boundingBox())!.y).toBe(cardTop);
      await expect(guestAction).toBeVisible();
      const guidance = guestAction.getByText('I dati saranno salvati solo sul dispositivo.');
      await expect(guidance).toBeVisible();
      await expect(guestAction).toHaveAccessibleName(/Continua senza account\s+I dati saranno salvati solo sul dispositivo\./);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    }
  }
});

test('Kinde entry scrolls without leaking local registration inputs or overflowing small screens', async ({ page }) => {
  await signedOutKinde(page);
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const card = page.locator('#auth-kinde-entry');
    const overlay = page.locator('#auth-overlay');
    await expect(card).toBeVisible();
    await expect(card.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
    await card.getByRole('button', { name: 'Registrati', exact: true }).click();
    await expect(card.getByRole('button', { name: 'Crea account' })).toBeVisible();
    await expect(card.getByRole('button', { name: /Continua senza account/ })).toBeVisible();
    await expect(page.locator('#auth-login-box')).toHaveCount(0);
    const adult = card.getByRole('checkbox', { name: 'Dichiaro di avere almeno 18 anni.' });
    const registration = card.getByRole('button', { name: 'Crea account' });
    await expect(adult).not.toBeChecked();
    await expect(registration).toBeDisabled();
    // Exactly one input is allowed: the age declaration, not local credentials or other fields.
    await expect(card.locator('input')).toHaveCount(1);
    await adult.check();
    await expect(registration).toBeEnabled();
    await adult.uncheck();
    await expect(registration).toBeDisabled();
    await card.getByRole('button', { name: 'Accedi', exact: true }).click();
    await expect(card.locator('input')).toHaveCount(0);
    await card.getByRole('button', { name: 'Registrati', exact: true }).click();
    await expect(adult).not.toBeChecked();
    await expect(registration).toBeDisabled();
    expect(await card.evaluate(el => getComputedStyle(el).overflowY)).toBe('visible');
    expect(await overlay.evaluate(el => getComputedStyle(el).overflowY)).toBe('auto');
    expect((await card.boundingBox())!.width).toBeGreaterThan(240);

    await page.setViewportSize({ width: 320, height: 568 });
    await card.getByRole('button', { name: /Continua senza account/ }).scrollIntoViewIfNeeded();
    await expect(card.getByText('I dati saranno salvati solo sul dispositivo.')).toBeVisible();
    await overlay.evaluate(el => { el.scrollTop = 0; });
    expect((await page.getByRole('heading', { name: 'TheLogBook', exact: true }).boundingBox())!.y).toBeGreaterThanOrEqual(-1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.setViewportSize({ width: 320, height: 850 });
  }
});

test('legal documents close inside the PWA without losing the registration choice', async ({ page }) => {
  await signedOutKinde(page);
  await page.setViewportSize({ width: 320, height: 568 });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/');
    const card = page.locator('#auth-kinde-entry');
    await card.getByRole('button', { name: 'Registrati', exact: true }).click();
    const adult = card.getByRole('checkbox', { name: 'Dichiaro di avere almeno 18 anni.' });
    await adult.check();
    const original = page.url();
    for (const [label, closeName] of [
      ['Informativa sulla privacy', 'Chiudi informativa'],
      ['Termini e condizioni', 'Chiudi termini'],
    ] as const) {
      const link = card.getByRole('link', { name: label });
      await link.click();
      const dialog = page.getByRole('dialog', { name: label });
      await expect(dialog).toBeVisible();
      const close = dialog.getByRole('button', { name: closeName });
      await expect(close).toBeFocused();
      const body = dialog.locator('.legal-document-content');
      expect(await body.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
      await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
      expect(await body.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      const bounds = await close.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.y).toBeGreaterThanOrEqual(0);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(568);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
      await close.click();
      await expect(dialog).toHaveCount(0);
      await expect(link).toBeFocused();
      expect(page.url()).toBe(original);
      await expect(adult).toBeChecked();
      await expect(card.getByRole('button', { name: 'Crea account' })).toBeEnabled();
    }
  }
});

async function continueAsGuest(page: Page) {
  await page.goto('/');
  await continueAsGuestWithLegalConsent(page);
  await page.getByRole('button', { name: 'Allenamento', exact: true }).waitFor();
}

test('hosted Kinde password handling never appears inside the PWA', async ({ page }) => {
  await signedOutKinde(page);
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/');
    const card = page.locator('#auth-kinde-entry');
    await expect(card.getByRole('button', { name: 'Accedi al tuo account' })).toBeVisible();
    await card.getByRole('button', { name: 'Registrati', exact: true }).click();
    await expect(card.getByRole('button', { name: 'Crea account' })).toBeVisible();
    await expect(card.getByRole('button', { name: /Continua senza account/ })).toBeVisible();
    await expect(card.locator('input[type="password"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Mostra password' })).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Modalità di accesso' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
  }
});

test('food search results remain visible and can be added to a meal', async ({ page }) => {
  await continueAsGuest(page);
  await page.getByRole('button', { name: 'Nutrizione', exact: true }).click();
  await page.getByRole('button', { name: 'Crea alimento' }).click();
  await page.locator('#cf-name').fill('Avena visuale');
  await page.locator('#cf-pro').fill('12');
  await page.locator('#cf-carbs').fill('60');
  await page.locator('#cf-fat').fill('6');
  await page.getByRole('button', { name: 'Salva alimento' }).click();
  await page.getByRole('searchbox', { name: 'Cerca alimento' }).fill('Avena visuale');
  const results = page.getByLabel('Alimenti trovati');
  await expect(results.getByText('Avena visuale')).toBeVisible();
  await results.getByRole('button', { name: 'Colazione' }).click();
  await expect(page.getByRole('button', { name: /Modifica porzione di Avena visuale/i })).toBeVisible();
});

test('completed workout report has a reachable close control on a narrow viewport', async ({ page }) => {
  await continueAsGuest(page);
  await page.getByRole('button', { name: 'Allenamento', exact: true }).click();
  await page.getByRole('button', { name: 'Allenamento libero' }).click();
  await page.getByRole('button', { name: 'Salta check-in e inizia' }).click();
  await page.getByRole('button', { name: /Termina/ }).click();
  await expect(page.getByRole('heading', { name: /andato l.allenamento/i })).toBeVisible();
  await page.getByRole('button', { name: 'Salva e termina' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const close = dialog.getByRole('button', { name: 'Chiudi', exact: true });
  await expect(close).toBeVisible();
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Chiudi e torna alla Home' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  const bounds = await close.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
  await close.click();
  await expect(dialog).toHaveCount(0);
});


test('Schede stays inside a 320px viewport and keeps the full muscle model in both themes', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await continueAsGuest(page);
  await page.getByRole('button', { name: 'Allenamento', exact: true }).click();
  await page.getByRole('tab', { name: 'Schede', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Schede', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Crea scheda' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.getByRole('button', { name: 'Crea scheda' }).click();
  await page.getByPlaceholder('Nome scheda').fill('Scheda mobile');
  const muscleSvg = page.locator('.routine-editor-muscle-map svg');
  await expect(muscleSvg).toBeVisible();

  const muscleFitsViewBox = await muscleSvg.evaluate((svgElement) => {
    const svg = svgElement as SVGSVGElement;
    const group = svg.querySelector('g') as SVGGElement | null;
    if (!group) return false;
    const contentBounds = group.getBBox();
    const viewBox = svg.viewBox.baseVal;
    return contentBounds.x >= viewBox.x
      && contentBounds.y >= viewBox.y
      && contentBounds.x + contentBounds.width <= viewBox.x + viewBox.width
      && contentBounds.y + contentBounds.height <= viewBox.y + viewBox.height;
  });
  expect(muscleFitsViewBox).toBe(true);

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 850 });
    const rect = await muscleSvg.evaluate(svg => {
      const parent = svg.parentElement?.getBoundingClientRect();
      const own = svg.getBoundingClientRect();
      return { svgWidth: own.width, svgLeft: own.left, svgRight: own.right, parentWidth: parent?.width ?? 0 };
    });
    expect(rect.parentWidth).toBeGreaterThan(0);
    expect(rect.svgWidth / rect.parentWidth).toBeGreaterThanOrEqual(0.9);
    expect(rect.svgLeft).toBeGreaterThanOrEqual(0);
    expect(rect.svgRight).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  }
  await page.setViewportSize({ width: 320, height: 850 });

  await page.locator('#routine-creation-form').getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(page.getByText('Scheda mobile', { exact: true })).toBeVisible();
  const routineCard = page.locator('.routine-library-card').filter({ hasText: 'Scheda mobile' });
  const menuTrigger = routineCard.getByRole('button', { name: 'Opzioni' });
  await menuTrigger.click();
  const menu = routineCard.getByRole('menu');
  await expect(menu).toBeVisible();
  // Inject a stress-length label into the actual DOM to exercise browser wrapping.
  await menu.locator('.context-menu-item-label').first().evaluate(label => {
    label.textContent = 'Voce lunga del menu SupercalifragilisticexpialidociousSupercalifragilisticexpialidocious';
  });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 850 });
    const bounds = await menu.boundingBox();
    const trigger = await menuTrigger.boundingBox();
    expect(bounds).not.toBeNull();
    expect(trigger).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect(trigger!.width).toBeGreaterThanOrEqual(44);
    expect(trigger!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  }
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 850 });
  await page.getByRole('button', { name: 'Apri scheda Scheda mobile' }).click();
  await expect(page.getByText('Muscoli coinvolti')).toBeVisible();

  const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(hasOverflow).toBe(false);

  await page.evaluate(() => localStorage.setItem('logbook:appearance:v1', 'dark'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Allenamento', exact: true }).click();
  await page.getByRole('tab', { name: 'Schede', exact: true }).click();
  await expect(page.getByText('Scheda mobile', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
});

test('adaptive appearance resolves system light and explicit dark on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await continueAsGuest(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'system');

  await page.evaluate(() => localStorage.setItem('logbook:appearance:v1', 'dark'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'dark');
  await expect(page.getByRole('button', { name: 'Allenamento', exact: true })).toBeVisible();
});
