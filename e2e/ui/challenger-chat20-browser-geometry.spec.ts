import { expect, test, type Page } from '../fixtures';
import { continueAsGuestWithLegalConsent } from '../guest-onboarding';

// These assertions use Chromium layout geometry. Vitest/jsdom cannot measure
// actual clipping, and a desktop browser does not emulate an OS virtual keyboard.
async function continueAsGuest(page: Page) {
  await page.goto('/');
  await continueAsGuestWithLegalConsent(page);
  await page.getByRole('button', { name: 'Allenamento', exact: true }).waitFor();
}

test('workout muscle SVG remains inside its real container from narrow mobile to desktop', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 850 });
  await continueAsGuest(page);
  await page.getByRole('button', { name: 'Allenamento', exact: true }).click();
  await page.getByRole('tab', { name: 'Schede', exact: true }).click();
  await page.getByRole('button', { name: 'Crea scheda' }).click();

  const model = page.locator('.routine-editor-muscle-map svg');
  await expect(model).toBeVisible();
  for (const width of [320, 375, 768, 1200]) {
    await page.setViewportSize({ width, height: 850 });
    const geometry = await model.evaluate(svg => {
      const svgRect = svg.getBoundingClientRect();
      const parentRect = svg.parentElement!.getBoundingClientRect();
      const documentWidth = document.documentElement.scrollWidth;
      const viewportWidth = document.documentElement.clientWidth;
      return {
        svgWidth: svgRect.width, parentWidth: parentRect.width,
        svgLeft: svgRect.left, svgRight: svgRect.right,
        parentLeft: parentRect.left, parentRight: parentRect.right,
        documentWidth, viewportWidth
      };
    });
    expect(geometry.svgWidth, `SVG absent at ${width}px`).toBeGreaterThan(0);
    expect(geometry.svgWidth, `SVG detached from container at ${width}px`).toBeLessThanOrEqual(geometry.parentWidth + 1);
    expect(geometry.svgLeft).toBeGreaterThanOrEqual(geometry.parentLeft - 1);
    expect(geometry.svgRight).toBeLessThanOrEqual(geometry.parentRight + 1);
    expect(geometry.documentWidth, `Horizontal document overflow at ${width}px`).toBeLessThanOrEqual(geometry.viewportWidth);
  }
});

test('measurements focus remains observable within a short real Chromium viewport', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await continueAsGuest(page);
  await page.getByRole('button', { name: 'Dati e statistiche', exact: true }).click();
  await page.getByRole('tab', { name: 'Misurazioni', exact: true }).click();
  await page.getByText('Altre misurazioni', { exact: true }).click();
  const bottomInput = page.locator('#measure-calves');
  await bottomInput.focus();
  await expect(bottomInput).toBeFocused();
  const bounds = await bottomInput.evaluate(input => {
    const rect = input.getBoundingClientRect();
    return {
      top: rect.top, bottom: rect.bottom,
      visibleHeight: window.visualViewport?.height ?? document.documentElement.clientHeight
    };
  });
  expect(bounds.top).toBeGreaterThanOrEqual(0);
  expect(bounds.bottom).toBeLessThanOrEqual(bounds.visibleHeight + 1);
});

test('Home empty charts and nutrition remain within their cards with large text', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await continueAsGuest(page);
  await page.locator('#weekly-volume-chart-card[aria-busy="false"]').waitFor();
  await page.locator('#volume-calories-correlation-card[aria-busy="false"]').waitFor();
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    const guestActionLines = await page.getByRole('button', { name: 'Accedi', exact: true }).evaluate(button => {
      const range = document.createRange();
      range.selectNodeContents(button);
      return range.getClientRects().length;
    });
    expect(guestActionLines).toBe(1);
    const checks = await page.evaluate(() => {
      const contained = (child: Element, parent: Element) => {
        const a = child.getBoundingClientRect();
        const b = parent.getBoundingClientRect();
        return { label: child.className, left: a.left - b.left, right: b.right - a.right, top: a.top - b.top, bottom: b.bottom - a.bottom };
      };
      const nutrition = document.querySelector('.home-nutrition')!;
      const nutritionParts = [...nutrition.querySelectorAll('.home-calorie-ring, .home-nutrition-details')].map(part => contained(part, nutrition));
      const emptyCharts = [...document.querySelectorAll('.home-chart-empty')].flatMap(empty =>
        [...empty.children].map(child => contained(child, empty.parentElement!)));
      return { nutritionParts, emptyCharts, overflow: document.documentElement.scrollWidth > innerWidth };
    });
    expect(checks.overflow).toBe(false);
    expect(checks.nutritionParts).toHaveLength(2);
    expect(checks.emptyCharts.length).toBeGreaterThan(0);
    for (const rect of [...checks.nutritionParts, ...checks.emptyCharts]) {
      expect(rect.left, `${rect.label} left`).toBeGreaterThanOrEqual(-1);
      expect(rect.right, `${rect.label} right`).toBeGreaterThanOrEqual(-1);
      expect(rect.top, `${rect.label} top`).toBeGreaterThanOrEqual(-1);
      expect(rect.bottom, `${rect.label} bottom`).toBeGreaterThanOrEqual(-1);
    }
  }
});

test('measurement date and disclosure remain readable with large text', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await continueAsGuest(page);
  await page.getByRole('button', { name: 'Dati e statistiche', exact: true }).click();
  await page.getByRole('tab', { name: 'Misurazioni', exact: true }).click();
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    const date = page.locator('#view-data .data-date-current strong');
    const summary = page.locator('#view-data .data-disclosure-summary').first();
    await expect(date).toBeVisible();
    await expect(summary).toBeVisible();
    const dateStyle = await date.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const parent = el.parentElement!.getBoundingClientRect();
      return { overflow: getComputedStyle(el).overflow, textOverflow: getComputedStyle(el).textOverflow, text: el.textContent, left: rect.left - parent.left, right: parent.right - rect.right, widthOverflow: el.scrollWidth - el.clientWidth };
    });
    expect(dateStyle.overflow).not.toBe('hidden');
    expect(dateStyle.textOverflow).not.toBe('ellipsis');
    expect(dateStyle.text?.trim().length).toBeGreaterThan(0);
    expect(dateStyle.left).toBeGreaterThanOrEqual(-1);
    expect(dateStyle.right).toBeGreaterThanOrEqual(-1);
    expect(dateStyle.widthOverflow).toBeLessThanOrEqual(1);
    const fit = await summary.evaluate(el => {
      const container = el.getBoundingClientRect();
      return [...el.querySelectorAll('.data-disclosure-copy strong, .data-disclosure-copy small')].map(child => {
        const rect = child.getBoundingClientRect();
        return { left: rect.left - container.left, right: container.right - rect.right, top: rect.top - container.top, bottom: container.bottom - rect.bottom, overflow: child.scrollWidth - child.clientWidth };
      });
    });
    expect(fit).toHaveLength(2);
    for (const rect of fit) {
      expect(rect.left).toBeGreaterThanOrEqual(-1);
      expect(rect.right).toBeGreaterThanOrEqual(-1);
      expect(rect.top).toBeGreaterThanOrEqual(-1);
      expect(rect.bottom).toBeGreaterThanOrEqual(-1);
      expect(rect.overflow).toBeLessThanOrEqual(1);
    }
  }
});

test('fixed notices clear navigation as text size and viewport change', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await continueAsGuest(page);
  await page.evaluate(() => {
    for (const name of ['sync-indicator', 'sync-error-toast', 'reload-prompt-toast']) {
      const notice = document.createElement('div');
      notice.className = name;
      notice.textContent = 'Avviso di prova';
      document.body.appendChild(notice);
    }
  });
  for (const size of ['100%', '200%']) {
    await page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 844 });
      await expect.poll(() => page.evaluate(() => {
        const navHeight = document.querySelector('.bottom-nav')!.getBoundingClientRect().height;
        return parseFloat(getComputedStyle(document.body).paddingBottom) - navHeight;
      }), { message: `body clearance: ${width}px, ${size}` }).toBeGreaterThan(0);
      for (const name of ['sync-indicator', 'sync-error-toast', 'reload-prompt-toast']) {
        await expect.poll(() => page.locator(`.${name}`).last().evaluate(notice =>
          document.querySelector('.bottom-nav')!.getBoundingClientRect().top - notice.getBoundingClientRect().bottom),
        { message: `${name}: ${width}px, ${size}` }).toBeGreaterThanOrEqual(0);
      }
    }
  }
});

test('guest workout and recovery timer survive navigation between sections', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await continueAsGuest(page);
  const nav = page.getByRole('navigation', { name: 'Navigazione principale' });
  await nav.getByRole('button', { name: 'Allenamento', exact: true }).click();
  await page.getByRole('tab', { name: 'Sessione', exact: true }).click();
  await page.getByRole('button', { name: 'Allenamento libero' }).click();
  await page.getByRole('button', { name: 'Salta check-in e inizia' }).click();
  await page.getByRole('button', { name: 'Avvia recupero', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pausa recupero', exact: true })).toBeVisible();

  await nav.getByRole('button', { name: 'Nutrizione', exact: true }).click();
  await nav.getByRole('button', { name: 'Allenamento', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pausa recupero', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Termina/ })).toBeVisible();
});
