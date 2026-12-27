// tests/homepage-community-designs.spec.ts
//
// Gary 2026-12-27: the homepage links to the custom-bars community gallery. The link
// always shows; a strip of the latest designs shows only once at least 4 are approved.
import { test, expect, Page } from '@playwright/test';

function designs(n: number) {
  return {
    status: 'ok',
    total: n,
    designs: Array.from({ length: Math.min(n, 4) }, (_, i) => ({
      design_id: `d${i}`, display_name: `Artist ${i}`, occasion: 'birthday',
      image_path: `/dao/designs/public/d${i}.png`,
    })),
    occasions: ['birthday'],
  };
}

async function mockGallery(page: Page, n: number) {
  await page.route('https://edgar.truesight.me/dao/designs/public?**', r =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(designs(n)) }));
  await page.route('https://edgar.truesight.me/dao/designs/public/*.png', r =>
    r.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') }));
}

test.describe('Homepage — community designs', () => {
  test('the link to the community gallery always shows', async ({ page }) => {
    await mockGallery(page, 1);
    await page.goto('/');
    const link = page.locator('.takepart-community a');
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', '/custom-chocolate-bars/#community');
  });

  test('with fewer than 4 designs there is no strip', async ({ page }) => {
    await mockGallery(page, 3);
    await page.goto('/');
    await page.waitForTimeout(800);
    await expect(page.locator('#community-strip')).toBeHidden();
  });

  test('with 4 or more designs the latest 4 show, credited', async ({ page }) => {
    await mockGallery(page, 9);
    await page.goto('/');
    const strip = page.locator('#community-strip');
    await expect(strip).toBeVisible();
    await expect(strip.locator('img')).toHaveCount(4);
    await expect(strip).toContainText('By Artist 0');
  });

  test('a failing Edgar leaves the link and hides the strip', async ({ page }) => {
    await page.route('https://edgar.truesight.me/dao/designs/public?**', r => r.fulfill({ status: 503, body: '' }));
    await page.goto('/');
    await page.waitForTimeout(800);
    await expect(page.locator('.takepart-community a')).toBeVisible();
    await expect(page.locator('#community-strip')).toBeHidden();
  });
});

test('white-label #community scrolls to the gallery once it loads', async ({ page }) => {
  await mockGallery(page, 2);
  await page.goto('/custom-chocolate-bars/#community');
  const section = page.locator('#wl-community');
  await expect(section).toBeVisible({ timeout: 10000 });
  await expect.poll(async () => section.evaluate(e => {
    const r = e.getBoundingClientRect();
    return r.top >= -5 && r.top < window.innerHeight / 2;
  }), { timeout: 5000 }).toBe(true);
});
