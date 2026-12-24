import { test, expect, Page } from '@playwright/test';

/**
 * Shared map (/map/): trees with a guardian, and your own trees in a
 * different colour (Kirsten, 2026-12-23). Data sources are stubbed; Leaflet
 * itself loads from unpkg as on the live page.
 */

const PLOTS = { type: 'FeatureCollection', features: [] };
const SUNMINT_TREES = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [-52.0950, -3.0946] }, properties: { species: 'Cacau' } },
  ],
};
const ADOPTED = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [-52.094956, -3.094517] },
      properties: { qr_id: 'MINE_1', guardian: 'Kiki’s C.', planting_farm: 'Fazenda Bom Sucesso', planting_region: 'Altamira, Para',
                    planted_at: '2026-09-03', scan_target: 'https://truesight.me/qr/?id=MINE_1' } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [-52.09502, -3.09468] },
      properties: { qr_id: 'OTHER_1', guardian: 'David F.', planting_farm: 'Fazenda Bom Sucesso', planting_region: 'Altamira, Para',
                    planted_at: '2026-09-03', scan_target: 'https://truesight.me/qr/?id=OTHER_1' } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [-52.09490, -3.09440] },
      properties: { qr_id: 'UNNAMED_1', guardian: '', planting_farm: 'Fazenda Bom Sucesso', planting_region: 'Altamira, Para',
                    planted_at: '2026-09-03', scan_target: 'https://truesight.me/qr/?id=UNNAMED_1' } },
  ],
};

async function stub(page: Page, opts: { adoptedFails?: boolean; mine?: string[] } = {}) {
  await page.route('**raw.githubusercontent.com/TrueSightDAO/sunmint/**', (route) => {
    const u = route.request().url();
    const body = u.includes('plots/') ? PLOTS : SUNMINT_TREES;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.route('**raw.githubusercontent.com/TrueSightDAO/lineage-assets/**', (route) =>
    opts.adoptedFails
      ? route.fulfill({ status: 404, body: 'nope' })
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ADOPTED) })
  );
  if (opts.mine) {
    const mine = opts.mine;
    await page.addInitScript((ids) => {
      localStorage.setItem('agroverse_map_my_trees', JSON.stringify({ mine: ids, guarding: [] }));
    }, mine);
  }
}

const fill = (color: string) => `#farm-map path[fill="${color}"]`;

test('your tree is orange, others with a guardian are blue, and ?tree= opens it', async ({ page }) => {
  await stub(page, { mine: ['MINE_1'] });
  await page.goto('/map/?tree=MINE_1');
  await expect(page.locator('.leaflet-popup-content h3')).toHaveText('Your tree', { timeout: 15000 });
  await expect(page.locator('.leaflet-popup-content')).toContainText('Fazenda Bom Sucesso, Altamira, Para');
  await expect(page.locator(fill('#ef6c00'))).toHaveCount(1);
  await expect(page.locator(fill('#1565c0'))).toHaveCount(1);
  await expect(page.locator('.legend-mine')).toBeVisible();
});

test('signed out: no "your trees", guardian shown by short name', async ({ page }) => {
  await stub(page);
  await page.goto('/map/?tree=MINE_1');
  await expect(page.locator('.leaflet-popup-content h3')).toHaveText('Kiki’s C.’s tree', { timeout: 15000 });
  await expect(page.locator(fill('#ef6c00'))).toHaveCount(0);
  await expect(page.locator(fill('#1565c0'))).toHaveCount(2);
  await expect(page.locator('#find-my-trees')).toBeVisible();   // offers sign-in instead
  await expect(page.locator('#show-my-trees')).toBeHidden();
});

test('"Show my trees" zooms to your trees', async ({ page }) => {
  await stub(page, { mine: ['MINE_1'] });
  await page.goto('/map/');
  await page.locator('#show-my-trees').click();
  await expect(page.locator(fill('#ef6c00'))).toHaveCount(1);
  await expect(page.locator(fill('#1565c0'))).toHaveCount(1, { timeout: 10000 }); // detail layer is on at this zoom
});

test('map still draws when the adopted-tree file fails', async ({ page }) => {
  await stub(page, { adoptedFails: true, mine: ['MINE_1'] });
  await page.goto('/map/');
  await expect(page.locator('#stat-trees')).toHaveText('1', { timeout: 15000 });
  await expect(page.locator('#show-my-trees')).toBeHidden();
});

test('trees with no guardian name get their own colour (green), not the guardian blue', async ({ page }) => {
  await stub(page);
  await page.goto('/map/?tree=UNNAMED_1');
  await expect(page.locator('.leaflet-popup-content h3')).toHaveText('No guardian yet', { timeout: 15000 });
  await expect(page.locator(fill('#1565c0'))).toHaveCount(2);   // the two named trees
  await expect(page.locator(fill('#2e7d32'))).toHaveCount(2);   // unnamed adopted + plain SunMint tree
  await expect(page.locator('.legend')).toContainText('No guardian yet');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
  test('?tree= link opens zoomed in on the tree', async ({ page }) => {
    await stub(page);
    await page.goto('/map/?tree=OTHER_1');
    await expect(page.locator('.leaflet-popup-content h3')).toHaveText('David F.’s tree', { timeout: 15000 });
    await page.waitForTimeout(1500); // let any leftover zoom animation finish
    await expect(page.locator('.leaflet-popup-content')).toBeVisible();
    // Zoomed in close, but not at the limit: there is still room to pinch closer.
    await expect(page.locator('.leaflet-control-zoom-in')).not.toHaveClass(/leaflet-disabled/);
    await expect(page.locator('.leaflet-control-zoom-out')).not.toHaveClass(/leaflet-disabled/);
  });

  test('two-finger pinch zooms the map in and out', async ({ page, context }) => {
    await stub(page);
    await page.goto('/map/?tree=OTHER_1');
    await expect(page.locator('.leaflet-popup-content h3')).toHaveText('David F.’s tree', { timeout: 15000 });
    await page.waitForTimeout(1500);
    const box = (await page.locator('#farm-map').boundingBox())!;
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2 + 80; // below the popup
    const cdp = await context.newCDPSession(page);
    const scale = () => page.evaluate(() =>
      new DOMMatrix(getComputedStyle(document.querySelector('.leaflet-proxy')!).transform).a);
    async function pinch(from: number, to: number) {
      const pts = (d: number) => [{ x: cx - d, y: cy, id: 0 }, { x: cx + d, y: cy, id: 1 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(from) });
      for (let i = 1; i <= 10; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(from + (to - from) * i / 10) });
        await page.waitForTimeout(30);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(1200);
    }
    const start = await scale();
    await pinch(30, 120);                       // fingers apart: closer in
    expect(await scale()).toBeGreaterThan(start);
    await pinch(120, 20);                       // fingers together: further out
    expect(await scale()).toBeLessThan(start);
  });
});

test('unknown ?tree= falls back to the overview', async ({ page }) => {
  await stub(page);
  await page.goto('/map/?tree=NOT_A_TREE');
  await expect(page.locator('#stat-trees')).toHaveText('1', { timeout: 15000 });
  await expect(page.locator('.leaflet-popup-content')).toHaveCount(0);
});

test.describe('finding your own tree from a shared link (Kirsten, 2026-12-23)', () => {
  test('signed out: the shared tree offers "Find my trees", which goes to My Trees and back', async ({ page }) => {
    await stub(page);
    await page.goto('/map/?tree=OTHER_1');
    const link = page.locator('.leaflet-popup-content a.find-mine');
    await expect(link).toHaveAttribute('href', '/my-trees/?then=map', { timeout: 15000 });
    await expect(page.locator('#find-my-trees')).toBeVisible();
    await expect(page.locator('#find-my-trees')).toHaveAttribute('href', '/my-trees/?then=map');
    await expect(page.locator('#show-my-trees')).toBeHidden();
  });

  test('signed in: "Looking for your own tree?" jumps to it', async ({ page }) => {
    await stub(page, { mine: ['MINE_1'] });
    await page.goto('/map/?tree=OTHER_1');
    await page.locator('.leaflet-popup-content a.find-mine').click({ timeout: 15000 });
    await expect(page.locator('.leaflet-popup-content h3', { hasText: 'Your tree' })).toBeVisible();
    await expect(page.locator('.leaflet-popup-content h3', { hasText: 'David F.' })).toHaveCount(0);
    await expect(page.locator('#find-my-trees')).toBeHidden();
  });

  test('?mine=1 opens on your tree', async ({ page }) => {
    await stub(page, { mine: ['MINE_1'] });
    await page.goto('/map/?mine=1');
    await expect(page.locator('.leaflet-popup-content h3')).toHaveText('Your tree', { timeout: 15000 });
  });
});

// Gary, 2026-12-24: counts while zoomed out, individual trees when zoomed in,
// and tapping a count zooms in to its trees.
test.describe('tree counts give way to the trees when zoomed in', () => {
  const FARM_PLOTS = {
    type: 'FeatureCollection',
    features: [{ type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [[[-52.10, -3.10], [-52.09, -3.10], [-52.09, -3.09], [-52.10, -3.09], [-52.10, -3.10]]] },
      properties: { plot_id: 'P1', farm_id: 'test-farm', name: 'Test Farm Plot 1', region: 'Altamira, Pará', hectares: 2 } }],
  };
  const TREES = {
    type: 'FeatureCollection',
    features: [
      // two at the farm ...
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-52.0950, -3.0946] }, properties: { species: 'Cacau', nearest_plot_id: 'P1', plot_dist_m: 10,
        tree_id: 'Edgar_TEST_001', last_measured: '2026-12-20T22:08:29.000Z', photo_url: 'https://raw.githubusercontent.com/TrueSightDAO/sunmint/main/images/test.jpg' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-52.0940, -3.0950] }, properties: { species: 'Cacau', nearest_plot_id: 'P1', plot_dist_m: 10, tree_id: 'Edgar_TEST_002' } },
      // ... and three at a planting site far from any farm
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-49.5000, -4.2000] }, properties: { species: 'Cacau' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-49.5010, -4.2010] }, properties: { species: 'Cacau' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-49.5020, -4.2005] }, properties: { species: 'Cacau' } },
    ],
  };
  async function stubCounts(page: Page) {
    await page.route('**raw.githubusercontent.com/TrueSightDAO/sunmint/**', (route) => {
      const body = route.request().url().includes('plots/') ? FARM_PLOTS : TREES;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.route('**raw.githubusercontent.com/TrueSightDAO/lineage-assets/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ type: 'FeatureCollection', features: [] }) }));
  }
  const badge = (n: string) => page => page.locator('#farm-map .tree-badge', { hasText: new RegExp('^' + n + '$') });
  // Leaflet draws off-screen circles as "M0 0"; count only the ones on screen.
  const treeDots = '#farm-map path[fill="#2e7d32"]:not([d="M0 0"])';

  test('tap a planting-site count: zooms in, the count goes, the trees show; zoom out and it swaps back', async ({ page }) => {
    await stubCounts(page);
    await page.goto('/map/');
    await page.locator('.region-pill', { hasText: 'Pará' }).click();
    await expect(badge('3')(page)).toBeVisible();
    await expect(page.locator(treeDots)).toHaveCount(0);

    await badge('3')(page).click();
    await expect(page.locator(treeDots).first()).toBeVisible({ timeout: 5000 });
    await expect(badge('3')(page)).toBeHidden();
    await expect(page.locator('.leaflet-popup')).toHaveCount(0);   // zooms, no popup

    // Zoom out past the threshold (zoom 11 -> 10 or below).
    for (let i = 0; i < 6; i++) { await page.locator('.leaflet-control-zoom-out').click(); await page.waitForTimeout(400); }
    await expect(badge('3')(page)).toBeVisible();
    await expect(page.locator(treeDots)).toHaveCount(0);
  });

  test('on a farm, the number zooms to its trees and the farm circle still opens its story', async ({ page }) => {
    await stubCounts(page);
    await page.goto('/map/');
    await page.locator('.region-pill', { hasText: 'Pará' }).click();
    await badge('2')(page).click();
    await expect(page.locator(treeDots).first()).toBeVisible({ timeout: 5000 });
    await expect(badge('2')(page)).toBeHidden();
    await expect(page.locator('.leaflet-popup')).toHaveCount(0);

    for (let i = 0; i < 6; i++) { await page.locator('.leaflet-control-zoom-out').click(); await page.waitForTimeout(400); }
    await expect(badge('2')(page)).toBeVisible();          // zoomed out again: the count is back
    // the count covers the small circle's top-right, so tap its lower-left
    await page.locator('#farm-map .farm-icon[title="Test Farm"]').click({ position: { x: 3, y: 12 } });
    await expect(page.locator('.leaflet-popup-content h3')).toHaveText('Test Farm');
  });

  // Gary, 2026-12-24: a tree with no guardian links to its record, and the
  // address bar keeps what is on screen so a refresh comes back to it.
  test('a tree with no guardian opens with a link to its record', async ({ page }) => {
    await stubCounts(page);
    await page.goto('/map/?tree=Edgar_TEST_001');
    const pop = page.locator('.leaflet-popup-content');
    await expect(pop.locator('h3')).toHaveText('No guardian yet', { timeout: 15000 });
    await expect(pop).toContainText('Test Farm');
    await expect(pop).toContainText('Cacau · planted 2026-12-20');
    await expect(pop.locator('a', { hasText: 'See this tree' }))
      .toHaveAttribute('href', 'https://truesight.me/sunmint/plots/?tree=Edgar_TEST_001');
    await expect(pop.locator('a', { hasText: 'See the photo' }))
      .toHaveAttribute('href', 'https://raw.githubusercontent.com/TrueSightDAO/sunmint/main/images/test.jpg');
  });

  test('zooming writes the view into the URL, and a refresh returns to it', async ({ page }) => {
    await stubCounts(page);
    await page.goto('/map/');
    await page.locator('.region-pill', { hasText: 'Pará' }).click();
    await badge('3')(page).click();
    await expect(page.locator(treeDots).first()).toBeVisible({ timeout: 5000 });
    await page.locator('.leaflet-control-zoom-in').click();
    await expect(page).toHaveURL(/[?&]at=-4\.\d+,-49\.\d+,\d+/);
    const before = await page.evaluate(() => location.search);
    const z = Number(/at=[^,]+,[^,]+,(\d+)/.exec(before)![1]);
    expect(z).toBeGreaterThanOrEqual(12);

    await page.reload();
    await expect(page.locator(treeDots).first()).toBeVisible({ timeout: 15000 });
    await expect(badge('3')(page)).toBeHidden();               // still zoomed in, not the overview
    expect(await page.evaluate(() => location.search)).toBe(before);
  });

  test('clicking a tree puts it in the URL; a refresh reopens it; closing takes it out', async ({ page }) => {
    await stubCounts(page);
    await page.goto('/map/?at=-3.0948,-52.0945,17');
    const dot = page.locator(treeDots).first();
    await expect(dot).toBeVisible({ timeout: 15000 });
    await page.locator(treeDots).nth(0).click();
    const pop = page.locator('.leaflet-popup-content');
    await expect(pop.locator('h3')).toHaveText('No guardian yet');
    await expect(page).toHaveURL(/[?&]tree=Edgar_TEST_00[12]/);
    const id = /tree=(Edgar_TEST_00[12])/.exec(page.url())![1];

    await page.reload();
    await expect(pop.locator('a', { hasText: 'See this tree' })).toHaveAttribute('href', new RegExp(id + '$'), { timeout: 15000 });
    await expect(page).toHaveURL(/[?&]at=-3\.\d+,-52\.\d+,17/);

    await page.locator('.leaflet-popup-close-button').click();
    await expect(page).not.toHaveURL(/tree=/);
    await expect(page).toHaveURL(/at=/);
  });

  test('an open farm goes in the URL too', async ({ page }) => {
    await stubCounts(page);
    await page.goto('/map/');
    await page.locator('.region-pill', { hasText: 'Pará' }).click();
    await page.locator('#farm-map .farm-icon[title="Test Farm"]').click({ position: { x: 3, y: 12 } });
    await expect(page.locator('.leaflet-popup-content h3')).toHaveText('Test Farm');
    await expect(page).toHaveURL(/[?&]farm=test-farm/);
    await page.reload();
    await expect(page.locator('.leaflet-popup-content h3')).toHaveText('Test Farm', { timeout: 15000 });
  });

  test('a plain visit only ever writes a real view into the URL', async ({ page }) => {
    await stubCounts(page);
    await page.goto('/map/');
    await expect(page.locator('.region-pill').first()).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(1500);
    // The page places itself (overview), which writes ?at= once; it must be a real view.
    expect(page.url()).toMatch(/\/map\/(\?at=-?\d+(\.\d+)?,-?\d+(\.\d+)?,\d+)?$/);
  });
});
