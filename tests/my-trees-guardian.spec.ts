import { test, expect } from '@playwright/test';

/**
 * KAN-239: naming a tree from My Trees.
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
      qr_id: 'TEST_QR_1',
      farm: 'Fazenda Teste',
      state: 'Bahia',
      country: 'Brazil',
      status: 'Planted',
      guardian_name: '',
      planted_at: '2026-01-01',
      minted_at: '2026-01-02'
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

test('lookup is sent SIGNED, never as a bare email', async ({ page }) => {
  let hashBody = '';
  page.on('request', (req) => {
    if (req.url().includes('/dao/my-trees-hash')) hashBody = req.postData() || '';
  });
  await page.goto('/my-trees/');
  await expect(page.locator('.tree-card')).toBeVisible({ timeout: 15000 });
  // The whole point of dao_protocol#223: identity comes from the signature.
  // Signed text carrying the email INSIDE the signed payload (the standalone
  // `email` form part is what dao_protocol#223 ignores).
  expect(hashBody).toContain('[MY TREES LOOKUP EVENT]');
  expect(hashBody).toContain('- Email: buyer@example.com');
  expect(hashBody).toContain('- Timestamp:');
  expect(hashBody).toContain('--------');
  expect(hashBody).not.toBe('{"email":"buyer@example.com"}');
});

test('naming a tree submits the exact label the GAS parser reads', async ({ page }) => {
  let submitted = '';
  page.on('request', (req) => {
    if (req.url().includes('/dao/submit_contribution')) submitted = req.postData() || '';
  });
  await page.goto('/my-trees/');
  await expect(page.locator('.tree-card')).toBeVisible({ timeout: 15000 });

  await page.click('.guardian-edit-toggle');
  await expect(page.locator('.guardian-form')).toBeVisible();
  await page.fill('.guardian-name', 'Green Gulch');
  await page.click('.guardian-save');

  await expect(page.locator('.guardian-msg.is-ok')).toContainText('Green Gulch', { timeout: 15000 });

  // Byte-level contract: the live GAS regex is /-\s+Tree Guardian Name:\s*([^\n]+)/i
  expect(submitted).toContain('- Tree Guardian Name: Green Gulch');
  expect(submitted).toMatch(/-\s+Tree Guardian Name:\s*Green Gulch/);
  expect(submitted).toContain('QR CODE UPDATE EVENT');
});

test('a refused save shows consumer copy, not a signature error', async ({ page }) => {
  await page.route('**/dao/submit_contribution', (route) =>
    route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'error', error: "This tree isn't linked to your email yet." })
    })
  );
  await page.goto('/my-trees/');
  await expect(page.locator('.tree-card')).toBeVisible({ timeout: 15000 });
  await page.click('.guardian-edit-toggle');
  await page.fill('.guardian-name', 'Someone Else');
  await page.click('.guardian-save');
  const msg = page.locator('.guardian-msg.is-error');
  await expect(msg).toBeVisible({ timeout: 15000 });
  await expect(msg).not.toContainText('signature_verification');
});

test('a bracketed tag is rejected before it reaches the server', async ({ page }) => {
  let called = false;
  page.on('request', (req) => {
    if (req.url().includes('/dao/submit_contribution')) called = true;
  });
  await page.goto('/my-trees/');
  await expect(page.locator('.tree-card')).toBeVisible({ timeout: 15000 });
  await page.click('.guardian-edit-toggle');
  await page.fill('.guardian-name', 'The [GIFT EVENT] Trust');
  await page.click('.guardian-save');
  await expect(page.locator('.guardian-msg.is-error')).toBeVisible({ timeout: 5000 });
  expect(called).toBe(false); // blocked client-side, never forwarded
});

// Gary, 2026-12-24: once a guardian name is set it is on the certificate, so
// My Trees no longer lets you change it.
test('a tree that already has a guardian name cannot be renamed', async ({ page }) => {
  await page.route('**raw.githubusercontent.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ trees: [{ ...TREES.trees[0], guardian_name: 'Anthony Amenta' }] }) })
  );
  await page.goto('/my-trees/');
  const card = page.locator('.tree-card');
  await expect(card).toBeVisible({ timeout: 15000 });
  await expect(card.locator('.tree-guardian')).toContainText('Anthony Amenta');
  await expect(card.locator('.guardian-edit-toggle')).toHaveCount(0);
  await expect(card.locator('.guardian-name')).toHaveCount(0);
  await expect(card.locator('.guardian-save')).toHaveCount(0);
  await expect(card.locator('.guardian-locked')).toContainText('can’t be changed');
});

test('after naming a tree, the name cannot be saved a second time', async ({ page }) => {
  let saves = 0;
  page.on('request', (req) => { if (req.url().includes('/dao/submit_contribution')) saves++; });
  await page.goto('/my-trees/');
  await expect(page.locator('.tree-card')).toBeVisible({ timeout: 15000 });
  await page.click('.guardian-edit-toggle');
  await page.fill('.guardian-name', 'Green Gulch');
  await page.click('.guardian-save');
  await expect(page.locator('.guardian-msg.is-ok')).toContainText('Green Gulch', { timeout: 15000 });
  await expect(page.locator('.guardian-save')).toHaveCount(0);
  await expect(page.locator('.guardian-edit-toggle')).toHaveCount(0);
  await expect(page.locator('.guardian-name')).toBeDisabled();
  await expect(page.locator('.guardian-locked')).toBeVisible();
  expect(saves).toBe(1);
});
