import { expect, test } from '../fixtures';
import { continueAsGuestWithLegalConsent } from '../guest-onboarding';

test('the mouse wheel scrolls the page and never changes a focused number', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto('/');
  await continueAsGuestWithLegalConsent(page);
  await page.getByRole('button', { name: 'Dati e statistiche', exact: true }).click();
  await page.getByRole('tab', { name: 'Misurazioni', exact: true }).click();

  const weight = page.locator('#measure-weight');
  await weight.fill('85');
  await weight.hover();
  await expect(weight).toBeFocused();
  // Real scrolling position, whichever element of the page scrolls.
  const top = async () => (await weight.boundingBox())!.y;
  const before = await top();
  await page.mouse.wheel(0, 60);
  await page.mouse.wheel(0, 60);
  await expect.poll(top).toBeLessThan(before);
  await expect(weight).toHaveValue('85');

  // The keyboard still steps the value.
  await weight.press('ArrowUp');
  await expect(weight).toHaveValue('85.1');
});
