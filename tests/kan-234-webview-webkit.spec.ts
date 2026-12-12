/**
 * KAN-234 — the webview guard under a GENUINE WebKit engine.
 *
 * Why this file exists. The guard tests in white-label-signin-status.spec.ts
 * drive `test.use({ userAgent })`, which runs them on the default project —
 * Chromium. The user agents are real, but the ENGINE is not, so a test titled
 * "mobile Safari" could pass while never touching WebKit. A label is not
 * evidence.
 *
 * The realistic matrix the guard actually has to get right:
 *   iOS in-app webviews (Gmail, Instagram, Facebook) run on WEBKIT.
 *   Android in-app webviews run on CHROMIUM.
 * The Chromium half is covered in the other spec. This file covers WebKit.
 *
 * ENGINE PROOF: navigator.vendor. A UA override cannot fake it —
 *   WebKit   -> "Apple Computer, Inc."
 *   Chromium -> "Google Inc."
 * so this test proves the engine it claims, not just the string it sends.
 */
import { test, expect } from '@playwright/test';
import { stubEdgar, seedReturningBrowser, countKeyGeneration, keygens, WL_PATH, EMAIL }
  from './white-label-signin-helpers';

const GMAIL_IOS_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const REAL_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

test.describe('KAN-234 webview guard — real WebKit engine', () => {
  test('the engine really is WebKit (an override cannot fake navigator.vendor)', async ({ page }) => {
    await page.goto(WL_PATH);
    const vendor = await page.evaluate(() => navigator.vendor);
    expect(vendor, 'this project must be genuine WebKit, not Chromium wearing a label')
      .toBe('Apple Computer, Inc.');
  });

  test.describe('Gmail iOS webview (WebKit in reality)', () => {
    test.use({ userAgent: GMAIL_IOS_UA, viewport: { width: 390, height: 844 } });

    test('blocked, zero keys minted, no Edgar call', async ({ page }) => {
      await countKeyGeneration(page);
      const stub = await stubEdgar(page);

      await page.goto(WL_PATH);

      expect(await page.evaluate(() => navigator.vendor)).toBe('Apple Computer, Inc.');
      await expect(page.locator('#wl-auth-webview')).toBeVisible();
      await expect(page.locator('#wl-auth-form')).toBeHidden();
      // The whole point of option (a): no orphaned key in a sandbox that dies.
      expect(await keygens(page)).toBe(0);
      expect(stub.calls.status).toHaveLength(0);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, 'no horizontal scroll at 390px').toBeLessThanOrEqual(1);

      await test.info().attach('kan-234-webview-webkit-390.png', {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      });
    });
  });

  test.describe('a returning browser with a real key is still blocked on WebKit', () => {
    test.use({ userAgent: GMAIL_IOS_UA, viewport: { width: 390, height: 844 } });

    test('an existing key must not be polled into a throwaway sandbox', async ({ page }) => {
      await countKeyGeneration(page);
      const stub = await stubEdgar(page);
      await seedReturningBrowser(page);

      await page.goto(WL_PATH);

      await expect(page.locator('#wl-auth-webview')).toBeVisible();
      await expect(page.locator('#wl-verify-state')).toBeHidden();
      expect(await keygens(page)).toBe(0);
      // Polling would resolve to ACTIVE and let the user into a gallery parked
      // in a webview sandbox -- the exact failure this guard prevents.
      expect(stub.calls.status).toHaveLength(0);
    });
  });

  test.describe('real mobile Safari on WebKit must NOT be blocked', () => {
    test.use({ userAgent: REAL_SAFARI_UA, viewport: { width: 390, height: 844 } });

    test('form shown, notice hidden, key minted normally', async ({ page }) => {
      await countKeyGeneration(page);
      await stubEdgar(page);

      await page.goto(WL_PATH);

      expect(await page.evaluate(() => navigator.vendor)).toBe('Apple Computer, Inc.');
      await expect(page.locator('#wl-auth-webview')).toBeHidden();
      await expect(page.locator('#wl-auth-form')).toBeVisible({ timeout: 20000 });
      // A false positive here locks out every returning iOS user -- worse than
      // the bug being fixed.
      expect(await keygens(page)).toBeGreaterThan(0);
    });
  });

  // ---------------------------------------------------------------
  // FALSE-POSITIVE CONTROLS, on the real engine.
  //
  // The Gmail-iOS failure this file caught taught the lesson: a guard that
  // blocks too much looks identical (green, no key minted) to a guard that is
  // correct, until a real Safari user cannot sign in. These tests exist so a
  // future tightening of the iOS rule cannot silently break real browsers.
  // ---------------------------------------------------------------
  test.describe('real iOS Safari must NOT be blocked', () => {
    test.use({ userAgent: REAL_SAFARI_UA, viewport: { width: 390, height: 844 } });

    test('form shown, notice hidden, key minted normally', async ({ page }) => {
      await countKeyGeneration(page);
      await page.goto(WL_PATH);

      expect(await page.evaluate(() => navigator.vendor)).toBe('Apple Computer, Inc.');
      await expect(page.locator('#wl-auth-webview')).toBeHidden();
      await expect(page.locator('#wl-auth-form')).toBeVisible();
      // Positive control: the counter must be ABLE to be nonzero on this engine,
      // otherwise "keygens === 0" in the blocked tests proves nothing at all.
      expect(await keygens(page)).toBeGreaterThan(0);
    });
  });

  test.describe('iOS Chrome (CriOS) must NOT be blocked', () => {
    // It is a WebKit embed, but it has its own persistent storage, so it is a
    // browser the user can actually complete sign-in in.
    test.use({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1',
      viewport: { width: 390, height: 844 },
    });

    test('form shown, not mistaken for Gmail webview', async ({ page }) => {
      await page.goto(WL_PATH);
      await expect(page.locator('#wl-auth-webview')).toBeHidden();
      await expect(page.locator('#wl-auth-form')).toBeVisible();
    });
  });

});
