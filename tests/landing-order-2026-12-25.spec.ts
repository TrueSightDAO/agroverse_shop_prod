import { test, expect } from '@playwright/test';

/**
 * Landing page order (Gary, 2026-12-25): shop first, then gifting, then why
 * to trust it, then the story in depth. Sold-out lots sit with the shipments,
 * not between the shop and gifting.
 */
test('landing sections run shop > gifting > trust > story', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#past-harvests')).toHaveCount(1, { timeout: 15000 });
  const ids = await page.evaluate(() =>
    [...document.querySelectorAll('body > section')].map((s) => s.id).filter(Boolean));
  expect(ids).toEqual(['home', 'products', 'take-part', 'traceability', 'mission', 'farmers', 'shipments', 'past-harvests', 'journeys']);
  await expect(page.locator('[data-past-harvests-slot]')).toHaveCount(0);
});

test('the hero "Shop" button lands on the products right below it', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero-cta-primary')).toHaveAttribute('href', '#products');
  const next = await page.evaluate(() => {
    let el = document.querySelector('#home')!.nextElementSibling;
    while (el && el.tagName !== 'SECTION') el = el.nextElementSibling;   // skip the hero's copy strip
    return el ? el.id : '';
  });
  expect(next).toBe('products');
});
