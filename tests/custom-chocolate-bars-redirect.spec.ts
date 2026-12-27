import { test, expect } from '@playwright/test';

// 2026-12-27: the custom bar studio moved from /white-label/ to /custom-chocolate-bars/
// (Keyword Planner: "custom chocolate bars" 1,600/mo vs "white label chocolate" 50/mo).
// Emailed sign-in links (?em=…&vk=…) and the #community anchor still point at the old
// path, so the old page must forward with the query string and hash intact.

test('old /white-label/ forwards to /custom-chocolate-bars/', async ({ page }) => {
  await page.goto('/white-label/');
  await page.waitForURL('**/custom-chocolate-bars/**');
  expect(new URL(page.url()).pathname).toBe('/custom-chocolate-bars/');
});

test('forwarding keeps the email-verification query string', async ({ page }) => {
  await page.goto('/white-label/?em=someone%40example.com&vk=abc123');
  await page.waitForURL('**/custom-chocolate-bars/**');
  const url = new URL(page.url());
  expect(url.pathname).toBe('/custom-chocolate-bars/');
  expect(url.searchParams.get('em')).toBe('someone@example.com');
  expect(url.searchParams.get('vk')).toBe('abc123');
});

test('forwarding keeps the #community anchor', async ({ page }) => {
  await page.goto('/white-label/#community');
  await page.waitForURL('**/custom-chocolate-bars/**');
  expect(new URL(page.url()).hash).toBe('#community');
});

test('new page carries the keyword in title, H1 and canonical; old page is noindex', async ({ page, request }) => {
  await page.goto('/custom-chocolate-bars/');
  await expect(page).toHaveTitle(/Custom & Personalized Chocolate Bars/);
  await expect(page.locator('h1')).toHaveText(/Custom & personalized chocolate bars/i);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://agroverse.shop/custom-chocolate-bars/');
  const old = await (await request.get('/white-label/')).text();
  expect(old).toContain('noindex');
});

test('tree claims on the page follow the label rules (a tree, Amazon only)', async ({ page }) => {
  await page.goto('/custom-chocolate-bars/');
  const text = (await page.locator('body').innerText()).toLowerCase();
  expect(text).not.toContain('atlantic');
  expect(text).not.toContain('cacao tree planted');
  expect(text).toContain('amazon rainforest');
});

test('nav and footer link to the new page', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('nav a', { hasText: 'Custom Bars' }).first()).toHaveAttribute('href', '/custom-chocolate-bars/');
  await expect(page.locator('footer a', { hasText: 'Custom Bars' })).toHaveAttribute('href', '/custom-chocolate-bars/');
});
