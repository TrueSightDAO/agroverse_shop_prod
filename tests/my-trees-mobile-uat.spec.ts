import { test, expect, devices } from '@playwright/test';

/** KAN-232 standing mobile UAT for the naming control on /my-trees/. */

const STUB = `window.DaoClient = class { constructor(o){this.o=o||{};} getPublicKey(){return 'STUB_PUBLIC_KEY';} sign(e,f){const l=Object.entries(f||{}).filter(([,v])=>v!=null).map(([k,v])=>'- '+k+': '+String(v));return Promise.resolve({shareText:'['+e+']\\n'+l.join('\\n\\n')+'\\n--------\\n'});} };`;
const TREES = { trees: [{ qr_id: 'TEST_QR_1', farm: 'Fazenda Teste', state: 'Bahia', country: 'Brazil', status: 'Planted', guardian_name: '' }] };

// Strip defaultBrowserType: Playwright forbids it inside a describe group
// (it would force a new worker). UA / viewport / touch / DPR are what matter.
const strip = (o: any) => { const { defaultBrowserType, ...rest } = o; return rest; };

const PROFILES = [
  { name: 'iphone-360', opts: strip({ ...devices['iPhone SE'], viewport: { width: 360, height: 780 } }) },
  { name: 'iphone-390', opts: strip({ ...devices['iPhone 13'] }) },
  { name: 'android-360', opts: strip({ ...devices['Pixel 5'], viewport: { width: 360, height: 800 } }) },
  { name: 'android-430', opts: strip({ ...devices['Pixel 7'], viewport: { width: 430, height: 932 } }) },
];

for (const p of PROFILES) {
  test.describe(p.name, () => {
    test.use(p.opts as any);

    test('mobile gates + naming flow', async ({ page }) => {
      await page.route('**/dao-client*.js', r => r.fulfill({ status: 200, contentType: 'application/javascript', body: STUB }));
      await page.route('**raw.githubusercontent.com**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(TREES) }));
      await page.route('**/dao/**', r => {
        const u = r.request().url();
        if (u.includes('/dao/my-trees-hash'))
          return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: 'abc123', cache_path: 'trees/abc123.json' }) });
        return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ACTIVE', signature_verification: 'success' }) });
      });
      await page.addInitScript(() => {
        localStorage.setItem('truesight_dao_public_key', 'STUB_PUBLIC_KEY');
        localStorage.setItem('truesight_dao_private_key', 'STUB_PRIVATE_KEY');
        localStorage.setItem('agroverse_my_trees_email', 'buyer@example.com');
      });

      await page.goto('/my-trees/');
      await expect(page.locator('.tree-card')).toBeVisible({ timeout: 15000 });
      await page.screenshot({ path: `uat-screens/${p.name}-1-card.png`, fullPage: true });

      // GATE 1: no horizontal scroll
      const overflow = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(overflow.scroll, `horizontal overflow ${overflow.scroll} > ${overflow.client}`).toBeLessThanOrEqual(overflow.client + 1);

      // open the form
      await page.click('.guardian-edit-toggle');
      await expect(page.locator('.guardian-form')).toBeVisible();
      await page.screenshot({ path: `uat-screens/${p.name}-2-form.png`, fullPage: true });

      // GATE 2: tap targets >= 44px
      const small = await page.evaluate(() => {
        const out: any[] = [];
        document.querySelectorAll('.guardian-edit-toggle, .guardian-save, .guardian-cancel, button, input, a.link-btn').forEach((el) => {
          const r = (el as HTMLElement).getBoundingClientRect();
          if (r.width === 0 && r.height === 0) return;
          if (r.height < 44 || r.width < 44) out.push({ tag: el.tagName, cls: (el as HTMLElement).className, w: Math.round(r.width), h: Math.round(r.height) });
        });
        return out;
      });
      expect(small, 'tap targets under 44px: ' + JSON.stringify(small)).toHaveLength(0);

      // GATE 3: inputs >= 16px (iOS zoom-on-focus)
      const fonts = await page.evaluate(() => {
        const out: any[] = [];
        document.querySelectorAll('input, textarea, select').forEach((el) => {
          const fs = parseFloat(getComputedStyle(el as HTMLElement).fontSize);
          if (fs > 0 && fs < 16) out.push({ cls: (el as HTMLElement).className, fs });
        });
        return out;
      });
      expect(fonts, 'inputs under 16px: ' + JSON.stringify(fonts)).toHaveLength(0);

      // naming flow end to end (touch)
      await page.fill('.guardian-name', 'Green Gulch');
      await page.screenshot({ path: `uat-screens/${p.name}-3-filled.png`, fullPage: true });
      await page.tap('.guardian-save').catch(() => page.click('.guardian-save'));
      await expect(page.locator('.guardian-msg.is-ok')).toBeVisible({ timeout: 15000 });
      await page.screenshot({ path: `uat-screens/${p.name}-4-saved.png`, fullPage: true });

      // the name is final once saved (Gary 2026-12-24): no second save
      await expect(page.locator('.guardian-save')).toHaveCount(0);

      // error state, on a fresh load of the still-unnamed tree
      await page.route('**/dao/submit_contribution', r =>
        r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ status: 'error', error: "This tree isn't linked to your email yet." }) }));
      await page.reload();
      await expect(page.locator('.tree-card')).toBeVisible({ timeout: 15000 });
      await page.click('.guardian-edit-toggle');
      await page.fill('.guardian-name', 'Someone Else');
      await page.click('.guardian-save');
      await expect(page.locator('.guardian-msg.is-error')).toBeVisible({ timeout: 15000 });
      await page.screenshot({ path: `uat-screens/${p.name}-5-error.png`, fullPage: true });
    });
  });
}
