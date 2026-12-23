import { test, expect } from '@playwright/test';

/**
 * Planting site vs cacao origin (Kirsten, 2026-12-23): a tree card must show
 * where the TREE was planted, not where the bag's cacao was grown.
 *
 * Harness copied from my-trees-guardian.spec.ts (KAN-239).
 *
 * The page loads a real DaoClient from unpkg. We intercept that ONE request and
 * serve a stub that reproduces the bundle's payload format exactly
 * (`- Label: value` lines wrapped in `[EVENT]` ... `--------`) so the assertion
 * on the submitted text is meaningful rather than a mock agreeing with itself.
 */

const STUB_CLIENT = `
window.DaoClient = class {
  constructor(opts) { this.opts = opts || {}; }
  getPublicKey() { return 'STUB_PUBLIC_KEY'; }
  sign(eventName, fields) {
    const lines = Object.entries(fields || {})
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => '- ' + k + ': ' + String(v));
    return Promise.resolve({
      shareText: '[' + String(eventName).trim() + ']\\n' + lines.join('\\n\\n') + '\\n--------\\n'
    });
  }
};
`;

const TREES = {
  trees: [
    {
      qr_id: 'TREE_WITH_SITE',
      farm: 'Oscar Farm',
      state: 'Bahia',
      country: 'Brazil',
      planting_farm: 'Fazenda Bom Sucesso',
      planting_region: 'Altamira, Para',
      status: 'ASSIGNED_TO_TREE',
      guardian_name: 'Kirsten',
      linked_tree: 'Edgar_20260903083528_005',
      planted_at: '2026-09-03',
      minted_at: '2025-05-05'
    },
    {
      qr_id: 'TREE_NO_SITE',
      farm: 'FounderHaus',
      state: 'Santa Catarina',
      country: 'Brazil',
      status: 'ASSIGNED_TO_TREE',
      guardian_name: '',
      planted_at: '2026-08-21',
      minted_at: '2026-08-21'
    }
  ]
};

test.beforeEach(async ({ page }) => {
  // Serve our stub in place of the sandboxed bundle.
  await page.route('**/dao-client*.js', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: STUB_CLIENT })
  );

  // Trees cache.
  await page.route('**raw.githubusercontent.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(TREES) })
  );

  // Edgar: one catch-all for every /dao/* call (the page uses
  // email_registration_status to decide whether to trust this browser —
  // leaving it unrouted lets it hit the REAL edgar and hide the cards).
  await page.route('**/dao/**', (route) => {
    const u = route.request().url();
    if (u.includes('/dao/my-trees-hash')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ token: 'abc123', cache_path: 'trees/abc123.json' }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'ACTIVE', signature_verification: 'success' }),
    });
  });

  // Pretend this browser was already verified.
  await page.addInitScript(() => {
    localStorage.setItem('truesight_dao_public_key', 'STUB_PUBLIC_KEY');
    localStorage.setItem('truesight_dao_private_key', 'STUB_PRIVATE_KEY');
    localStorage.setItem('agroverse_my_trees_email', 'buyer@example.com');
  });
});

test('card shows the planting site, with the cacao origin as a separate fact', async ({ page }) => {
  await page.goto('/my-trees/');
  const card = page.locator('.tree-card[data-qr-id="TREE_WITH_SITE"]');
  await expect(card).toBeVisible({ timeout: 15000 });
  await expect(card.locator('h3')).toHaveText('Fazenda Bom Sucesso');
  await expect(card.locator('.tree-location')).toHaveText('Altamira, Para, Brazil');
  await expect(card.locator('.tree-facts')).toContainText('Cacao from: Oscar Farm, Bahia');
  await expect(card.locator('.tree-location')).not.toContainText('Bahia');
});

test('without a planting site the card keeps the old display', async ({ page }) => {
  await page.goto('/my-trees/');
  const card = page.locator('.tree-card[data-qr-id="TREE_NO_SITE"]');
  await expect(card).toBeVisible({ timeout: 15000 });
  await expect(card.locator('h3')).toHaveText('FounderHaus');
  await expect(card.locator('.tree-location')).toHaveText('Santa Catarina, Brazil');
  await expect(card.locator('.tree-facts')).not.toContainText('Cacao from');
});

test('linked tree links to the shared map, and the map learns which trees are yours', async ({ page }) => {
  await page.goto('/my-trees/');
  const card = page.locator('.tree-card[data-qr-id="TREE_WITH_SITE"]');
  await expect(card).toBeVisible({ timeout: 15000 });
  await expect(card.locator('a.tree-map-link')).toHaveAttribute('href', '/map/?tree=TREE_WITH_SITE');
  // No linked tree yet -> no map link.
  await expect(page.locator('.tree-card[data-qr-id="TREE_NO_SITE"] a.tree-map-link')).toHaveCount(0);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('agroverse_map_my_trees') || 'null'));
  expect(stored.mine.sort()).toEqual(['TREE_NO_SITE', 'TREE_WITH_SITE']);
  expect(JSON.stringify(stored)).not.toContain('@');
});

test('arriving from the map ("Find my trees") goes back to the map showing your trees', async ({ page }) => {
  await page.goto('/my-trees/?then=map');
  await page.waitForURL('**/map/?mine=1', { timeout: 15000 });
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('agroverse_map_my_trees') || 'null'));
  expect(stored.mine).toContain('TREE_WITH_SITE');
  expect(await page.evaluate(() => localStorage.getItem('agroverse_my_trees_then'))).toBeNull();
});

test('without ?then=map, My Trees stays put', async ({ page }) => {
  await page.goto('/my-trees/');
  await expect(page.locator('.tree-card[data-qr-id="TREE_WITH_SITE"]')).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(500);
  expect(new URL(page.url()).pathname).toBe('/my-trees/');
});
