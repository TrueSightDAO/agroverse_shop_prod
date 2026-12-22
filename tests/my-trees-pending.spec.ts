import { test, expect, devices } from '@playwright/test';

/**
 * KAN-276 (design Stage 1): purchased-but-unlinked QR codes reach the buyer.
 *
 * A SOLD QR that was never linked to a tree is not a tree, so the payload puts
 * it in `pending`, never in `trees`. This spec covers the page side:
 *   1. a buyer holding ONLY pending purchases sees the Awaiting section and is
 *      NOT shown the empty state (that was the deadlock -- they were invisible);
 *   2. a pending purchase is never rendered as a planted tree;
 *   3. the naming control on a pending card saves through the same signed path
 *      as a linked tree (Edgar re-checks ownership, the page adds no gate).
 */

const STUB = `window.DaoClient = class { constructor(o){this.o=o||{};} getPublicKey(){return 'STUB_PUBLIC_KEY';} sign(e,f){const l=Object.entries(f||{}).filter(([,v])=>v!=null).map(([k,v])=>'- '+k+': '+String(v));return Promise.resolve({shareText:'['+e+']\\n'+l.join('\\n\\n')+'\\n--------\\n'});} };`;

const PENDING_ONLY = {
  tree_count: 0,
  trees: [],
  pending_count: 2,
  pending: [
    { qr_id: '2024_20261027_3', farm: 'Oscar Farm', state: 'Bahia', country: 'Brazil', status: 'SOLD', purchased_at: '2026-12-14' },
    { qr_id: '2025_20261025_13', farm: 'Oscar Farm', status: 'SOLD', purchased_at: '2026-12-14' },
  ],
};

const MIXED = {
  tree_count: 1,
  trees: [{ qr_id: 'TEST_QR_1', farm: 'Fazenda Teste', state: 'Bahia', country: 'Brazil', status: 'Planted', guardian_name: '' }],
  pending_count: 1,
  pending: [{ qr_id: '2024_20261027_3', farm: 'Oscar Farm', status: 'SOLD', purchased_at: '2026-12-14' }],
};

const EMPTY = { tree_count: 0, trees: [], pending_count: 0, pending: [] };

const strip = (o: any) => { const { defaultBrowserType, ...rest } = o; return rest; };
const PROFILES = [
  { name: 'iphone-390', opts: strip({ ...devices['iPhone 13'] }) },
  { name: 'android-360', opts: strip({ ...devices['Pixel 5'], viewport: { width: 360, height: 800 } }) },
];

async function boot(page: any, fixture: any) {
  await page.route('**/dao-client*.js', (r: any) => r.fulfill({ status: 200, contentType: 'application/javascript', body: STUB }));
  await page.route('**raw.githubusercontent.com**', (r: any) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture) }));
  await page.route('**/dao/**', (r: any) => {
    const u = r.request().url();
    if (u.includes('/dao/my-trees-hash'))
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: 'abc123', cache_path: 'trees/abc123.json' }) });
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ACTIVE', signature_verification: 'success' }) });
  });
  await page.addInitScript(() => {
    localStorage.setItem('truesight_dao_public_key', 'STUB_PUBLIC_KEY');
    localStorage.setItem('truesight_dao_private_key', 'STUB_PRIVATE_KEY');
    localStorage.setItem('agroverse_my_trees_email', 'garyjob@gmail.com');
  });
  await page.goto('/my-trees/');
}

for (const p of PROFILES) {
  test.describe(p.name, () => {
    test.use(p.opts as any);

    test('pending-only buyer sees Name a guardian, not the empty state', async ({ page }) => {
      await boot(page, PENDING_ONLY);

      await expect(page.locator('.pending-section')).toBeVisible({ timeout: 15000 });
      await expect(page.locator('.pending-heading')).toContainText('Name a guardian');
      await expect(page.locator('.tree-card.is-pending')).toHaveCount(2);

      // The deadlock case: these buyers used to hit "No trees linked yet".
      await expect(page.locator('.state-box')).toHaveCount(0);
      await expect(page.getByText('No trees linked to this email yet')).toHaveCount(0);

      // A pending purchase is never presented as a planted tree.
      await expect(page.locator('.trees-summary')).toHaveCount(0);
      await page.screenshot({ path: `uat-screens/${p.name}-kan276-pending-only.png`, fullPage: true });
    });

    test('naming a pending purchase saves through the signed path', async ({ page }) => {
      await boot(page, PENDING_ONLY);

      const card = page.locator('.tree-card.is-pending').first();
      await card.locator('.guardian-edit-toggle').click();
      await card.locator('.guardian-name').fill('Gary\u2019s mother');
      await card.locator('.guardian-save').click();

      await expect(card.locator('.guardian-msg')).toContainText('Saved', { timeout: 15000 });
      await page.screenshot({ path: `uat-screens/${p.name}-kan276-named.png`, fullPage: true });
    });

    test('mixed buyer sees both sections', async ({ page }) => {
      await boot(page, MIXED);

      await expect(page.locator('.trees-summary')).toContainText('1 tree sponsored');
      await expect(page.locator('.tree-card:not(.is-pending)')).toHaveCount(1);
      await expect(page.locator('.tree-card.is-pending')).toHaveCount(1);
      await expect(page.locator('.pending-section')).toBeVisible();
      await page.screenshot({ path: `uat-screens/${p.name}-kan276-mixed.png`, fullPage: true });
    });

    test('truly empty payload still shows the empty state', async ({ page }) => {
      await boot(page, EMPTY);
      await expect(page.getByText('No trees linked to this email yet')).toBeVisible({ timeout: 15000 });
      await expect(page.locator('.pending-section')).toHaveCount(0);
    });

    test('mobile gates hold with the pending section rendered', async ({ page }) => {
      await boot(page, MIXED);
      await expect(page.locator('.pending-section')).toBeVisible({ timeout: 15000 });

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'horizontal scroll').toBeLessThanOrEqual(1);

      // Open a pending card's form, then measure the tap targets + input size.
      const card = page.locator('.tree-card.is-pending').first();
      await card.locator('.guardian-edit-toggle').click();
      await card.locator('.guardian-name').waitFor();

      const small = await page.evaluate(() => {
        const bad: string[] = [];
        document.querySelectorAll('.pending-section button, .pending-section a').forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && (r.height < 44 || r.width < 44)) bad.push(`tap ${el.className || el.tagName} ${Math.round(r.width)}x${Math.round(r.height)}`);
        });
        document.querySelectorAll('.pending-section input').forEach((el) => {
          const fs = parseFloat(getComputedStyle(el).fontSize);
          if (fs < 16) bad.push(`input ${el.className} font ${fs}px`);
        });
        return bad;
      });
      expect(small, 'KAN-232 mobile gates').toEqual([]);
      await page.screenshot({ path: `uat-screens/${p.name}-kan276-form.png`, fullPage: true });
    });
  });
}
