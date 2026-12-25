import { test, expect } from '@playwright/test';

/**
 * Prices (Gary, 2026-12-24): the four 81% dark chocolate bars are $12;
 * custom bars and corporate gifting are $20 a bar, design included, no
 * minimum, both ordered on the Custom bars page. The monthly subscription,
 * the Ceremonial Cacao bar and the Premium Dark bar page stay at $10.
 */
const BARS = [
  'organic-81-dark-chocolate-bar-50g-oscar-bahia-2024',
  'organic-81-dark-chocolate-bar-50g-fazenda-santa-ana-bahia-2023',
  'organic-81-dark-chocolate-bar-50g-fazenda-sao-jorge-bahia-2024',
  'organic-81-dark-chocolate-bar-50g-vivi-jesus-do-deus-bahia-2025',
];

test('the catalog prices the 81% bars at $12 and custom bars at $20; others unchanged', async ({ page }) => {
  await page.goto('/');
  const prices = await page.evaluate((ids) => {
    const P = (window as any).PRODUCTS;
    return { bars: ids.map((i: string) => P[i].price), custom: P['custom-white-label-chocolate-bar-50g'].price,
             premium: P['generic-premium-dark-chocolate-bar'].price };
  }, BARS);
  expect(prices.bars).toEqual([12, 12, 12, 12]);
  expect(prices.custom).toBe(20);
  expect(prices.premium).toBe(10);
});

for (const slug of BARS) {
  test(`product page ${slug.split('-50g-')[1]}: $12 shown, in the cart button and in JSON-LD`, async ({ page }) => {
    await page.goto(`/product-page/${slug}/`);
    await expect(page.locator('.product-price')).toHaveText('$12.00');
    await expect(page.locator(`[data-product-id="${slug}"]`)).toHaveAttribute('data-product-price', '12.00');
    const ld = await page.locator('script[type="application/ld+json"]').allTextContents();
    expect(ld.join(' ')).toContain('"price": "12.00"');
    expect(ld.join(' ')).not.toContain('"price": "10.00"');
  });
}

test('home page: the 81% bars are $12, and the one custom-bar card (gifts and corporate) says $20, design included, no minimum', async ({ page }) => {
  await page.goto('/');
  for (const slug of BARS) {
    await expect(page.locator(`[data-product-id="${slug}"]`)).toHaveAttribute('data-product-price', '12.00');
  }
  // Gary 2026-12-25: custom bars and corporate gifting were the same offer,
  // so the home page has one card that covers both.
  const card = page.locator('.takepart-card');
  await expect(card).toHaveCount(1);
  await expect(card.locator('h3')).toHaveText('Custom bars, for gifts or for work');
  await expect(card).toContainText('company logo');
  await expect(card.locator('.takepart-price')).toHaveText('$20 a bar · design included · no minimum');
  await expect(card).toHaveAttribute('href', '/white-label/index.html');
});

test('adding an 81% bar to the cart charges $12', async ({ page }) => {
  // js/cart.js replaces the price it is given with the catalog price
  // (window.PRODUCTS), so the catalog is what is charged. Pass a wrong price
  // to prove it; skip the live stock check, which is not what this tests.
  await page.goto(`/product-page/${BARS[0]}/`);
  const subtotal = await page.evaluate(async (id) => {
    const C = (window as any).Cart;
    const r = await C.add({ productId: id, name: 'x', price: 1, quantity: 1 }, { skipInventoryCheck: true });
    return { ok: r && r.success, subtotal: C.getSubtotal() };
  }, BARS[0]);
  expect(subtotal).toEqual({ ok: true, subtotal: 12 });
});
