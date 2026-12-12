// @ts-check
/**
 * KAN-233 (shop half / U2) — "Check Status" must POLL, never re-register.
 *
 * Regression 1: the old handler re-submitted [EMAIL REGISTERED EVENT], and
 * Edgar re-ran registration on every re-submit, firing a FRESH verification
 * email each time. A user who had already clicked their link got another
 * email instead of their gallery.
 *
 * Regression 2 (silent): an RSA SPKI public key is base64 and routinely
 * contains '+'. In a query string '+' decodes to a SPACE, so an unencoded key
 * matches no signature row and Edgar answers HTTP 200 {"status":"NONE"}
 * forever — a wrong answer with no error to catch. Measured live against
 * edgar.truesight.me on 2026-12-10 with one key: unencoded -> NONE,
 * encodeURIComponent -> ACTIVE.
 *
 * Regression 3: `initAuth()` showed the email form to a browser that had
 * already registered, and minted a key unconditionally on every page load.
 * A returning user who was in fact verified saw a sign-in form, not their
 * gallery; a link opened in an in-app webview minted a throwaway key.
 */
import { test, expect, devices, webkit, chromium } from '@playwright/test';

// Shared harness lives in white-label-signin-helpers.ts so the Chromium and
// genuine-WebKit specs drive identical stubs (two copies drift; a drifted stub
// makes a green test meaningless).
import {
  WL_PATH,
  PK,
  EMAIL,
  stubEdgar,
  countKeyGeneration,
  seedReturningBrowser,
  keygens,
} from './white-label-signin-helpers';

test.describe('wl-verify-check polls instead of re-registering', () => {
  test('fresh browser: form, then real submit, then Check Status reads instead of writing', async ({ page }) => {
    await countKeyGeneration(page);
    const stub = await stubEdgar(page);

    await page.goto(WL_PATH);
    await expect(page.locator('#wl-auth-form')).toBeVisible();
    await expect(page.locator('#wl-verify-check')).toBeHidden();

    await page.fill('#wl-email', EMAIL);
    await page.click('#wl-auth-btn');
    await expect(page.locator('#wl-verify-state')).toBeVisible();
    expect(stub.calls.register, 'the submit itself must register').toBeGreaterThan(0);

    const registerAfterSubmit = stub.calls.register;
    const pkInStorage = await page.evaluate(() => localStorage.getItem('publicKey'));
    expect(pkInStorage, 'a keypair must exist after an explicit submit').not.toBeNull();

    // Precondition: the minted key must actually contain the hostile chars, or
    // the encoding assertions below would pass without exercising anything.
    expect(pkInStorage!, "minted key must contain '+' to make the %2B assert meaningful").toContain('+');

    await page.click('#wl-verify-check');
    await expect.poll(() => stub.calls.status.length, { timeout: 20000 }).toBeGreaterThan(0);

    for (const raw of stub.calls.status) {
      // Semantic: it must decode back to the stored key byte-for-byte.
      expect(new URL(raw).searchParams.get('public_key'), 'public_key must round-trip exactly').toBe(pkInStorage);
      // Literal: '+' must go on the wire as %2B.
      const q = raw.split('public_key=')[1]?.split('&')[0] ?? '';
      expect(q, "'+' must be sent as %2B").toContain('%2B');
      expect(q, 'no bare + may reach Edgar').not.toMatch(/\+/);
    }
    expect(stub.calls.register, 'Check Status must never re-submit EMAIL REGISTERED').toBe(registerAfterSubmit);
    expect(await keygens(page), 'a submitted key already exists; nothing to mint').toBe(1);
  });

  test('pending state is restored on page load without re-registering or minting', async ({ page }) => {
    await countKeyGeneration(page);
    await seedReturningBrowser(page);
    const stub = await stubEdgar(page);
    stub.state.status = 'VERIFYING';

    await page.goto(WL_PATH);

    // A returning, not-yet-verified browser gets the verify state — NOT the form.
    await expect(page.locator('#wl-verify-state')).toBeVisible();
    await expect(page.locator('#wl-auth-form')).toBeHidden();
    await expect(page.locator('#wl-verify-check')).toBeVisible();
    await expect(page.locator('#wl-verify-msg')).toContainText(EMAIL);

    // Polling starts on its own.
    await expect.poll(() => stub.calls.status.length, { timeout: 20000 }).toBeGreaterThan(0);

    const raw = stub.calls.status[0];
    expect(new URL(raw).searchParams.get('public_key')).toBe(PK);
    const q = raw.split('public_key=')[1]?.split('&')[0] ?? '';
    expect(q, "'+' must be sent as %2B").toContain('%2B');
    expect(q, "'/' must be sent as %2F").toContain('%2F');

    // The whole point: a page load must not fire a fresh verification email.
    expect(stub.calls.register, 'loading the page must not re-register').toBe(0);
    expect(await keygens(page), 'a browser that already holds a key must not mint').toBe(0);
  });

  test('verified browser goes straight to the gallery on load', async ({ page }) => {
    await countKeyGeneration(page);
    await seedReturningBrowser(page);
    const stub = await stubEdgar(page);
    stub.state.status = 'ACTIVE';

    await page.goto(WL_PATH);

    await expect(page.locator('#wl-gallery')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#wl-auth-form')).toBeHidden();
    expect(stub.calls.register, 'a verified browser must not re-register on load').toBe(0);
    expect(await keygens(page)).toBe(0);
  });

  test('pending -> ACTIVE: Check Status signs in and polling settles', async ({ page }) => {
    await countKeyGeneration(page);
    await seedReturningBrowser(page);
    const stub = await stubEdgar(page);
    stub.state.status = 'VERIFYING';

    await page.goto(WL_PATH);
    await expect(page.locator('#wl-verify-state')).toBeVisible();
    await expect.poll(() => stub.calls.status.length, { timeout: 20000 }).toBeGreaterThan(0);

    // The user clicks their emailed link; the ALREADY-RUNNING poll must notice,
    // with no further click. (The button is deliberately disabled while a poll
    // is in flight, so clicking here is not a valid way to drive this.)
    stub.state.status = 'ACTIVE';
    await expect(page.locator('#wl-gallery')).toBeVisible({ timeout: 30000 });

    const settled = stub.calls.status.length;
    await page.waitForTimeout(12000); // past the 10s backoff ceiling
    expect(stub.calls.status.length, 'polling must stop once ACTIVE').toBe(settled);
    expect(stub.calls.register).toBe(0);
    expect(await keygens(page)).toBe(0);
  });

  test('NONE: stops polling and REVEALS a usable sign-in form, not a dead end', async ({ page }) => {
    await seedReturningBrowser(page);
    const stub = await stubEdgar(page);
    stub.state.status = 'NONE';

    await page.goto(WL_PATH);

    // The old copy said "sign in with your email address above" while
    // initAuth() had hidden #wl-auth-form -- a promise pointing at a form that
    // was not on screen. The form must actually come back.
    await expect(page.locator('#wl-auth-form')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#wl-email')).toBeVisible();

    // Prefilled with the address we already hold, so the user does not retype it.
    await expect(page.locator('#wl-email')).toHaveValue(EMAIL);

    // The explanation lands in #wl-auth-error, NOT #wl-verify-error: the verify
    // state is hidden, so a message written inside it would vanish with it.
    await expect(page.locator('#wl-auth-error')).toContainText(/not registered/i);

    // The state that promised a form is gone, along with its own controls.
    await expect(page.locator('#wl-verify-state')).toBeHidden();
    await expect(page.locator('#wl-verify-check')).toBeHidden();

    // KAN-232 measurable gate: the button must be tappable.
    const box = await page.locator('#wl-auth-btn').boundingBox();
    expect(box, '#wl-auth-btn must be laid out').not.toBeNull();
    expect(box!.height, '#wl-auth-btn must be >= 44px tall').toBeGreaterThanOrEqual(44);

    const settled = stub.calls.status.length;
    await page.waitForTimeout(12000);
    expect(stub.calls.status.length, 'an unregistered key must not keep polling').toBe(settled);
    expect(stub.calls.register).toBe(0);
  });

  // Envoy's blocker verified under the KAN-232 mobile gate as well: the reveal
  // has to work on a phone, which is where a white-label sign-in link is opened.
  for (const { engineName, engineType, deviceName, width } of [
    { engineName: 'WebKit', engineType: webkit, deviceName: 'iPhone 13', width: 390 },
    { engineName: 'Chromium', engineType: chromium, deviceName: 'Galaxy S9+', width: 390 },
  ] as const) {
    test(`${engineName} @ ${width}px — NONE reveals a usable, tappable sign-in form`, async () => {
      const engine = await engineType.launch();
      const ctx = await engine.newContext({
        ...devices[deviceName],
        viewport: { width, height: 780 },
      });
      const page = await ctx.newPage();
      await seedReturningBrowser(page);
      const stub = await stubEdgar(page);
      stub.state.status = 'NONE';

      const ua = await page.evaluate(() => navigator.userAgent);
      if (engineName === 'WebKit') {
        expect(ua, 'WebKit must not be Chromium in disguise').toContain('AppleWebKit');
        expect(ua, 'WebKit must not report Chrome').not.toMatch(/Chrome\//);
      }

      await page.goto(WL_PATH);

      await expect(page.locator('#wl-auth-form')).toBeVisible({ timeout: 20000 });
      await expect(page.locator('#wl-email')).toBeVisible();
      await expect(page.locator('#wl-email')).toHaveValue(EMAIL);
      await expect(page.locator('#wl-auth-error')).toContainText(/not registered/i);
      await expect(page.locator('#wl-verify-state')).toBeHidden();

      // KAN-232 measurable gates on the revealed form
      const btn = page.locator('#wl-auth-btn');
      const box = await btn.boundingBox();
      expect(box, 'sign-in button must be laid out').not.toBeNull();
      expect(box!.height, 'tap target >= 44px').toBeGreaterThanOrEqual(44);
      expect(box!.width, 'tap target >= 44px').toBeGreaterThanOrEqual(44);

      const inputFont = await page.locator('#wl-email').evaluate(
        (el) => parseFloat(getComputedStyle(el).fontSize),
      );
      expect(inputFont, 'input >= 16px so iOS does not zoom on focus').toBeGreaterThanOrEqual(16);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `no horizontal scroll at ${width}px`).toBeLessThanOrEqual(1);

      await test.info().attach(`none-reveal-${engineName}-${width}.png`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });

      await ctx.close();
      await engine.close();
    });
  }

  // NO_KEY (no key material in this browser) cannot be reached from a page load:
  // initAuth() calls ensureKeypair() before anything renders, so every browser
  // gets a key and the poll then answers NONE. The revealSignInForm() branch for
  // NO_KEY is therefore defence in depth -- it becomes testable only once minting
  // moves to on-demand (parked: KAN-234, awaiting the on-demand-minting decision).
  // Asserting it today would be a test that can never fail, so it is not written.
});

test.describe('mobile engines render the sign-in surface', () => {
  // Real engines. The previous version of this block was named "WebKit" but ran on the
  // chromium project with an iPhone descriptor -- it exercised Chromium, not WebKit.
  // KAN-232 requires the real engines at 360/390/430 with measurable gates.
  const ENGINES: Array<[string, any, string]> = [
    ['WebKit', webkit, 'iPhone 13'],
    ['Chromium', chromium, 'Pixel 7'],
  ];
  const WIDTHS = [360, 390, 430];

  for (const [engineName, engineType, deviceName] of ENGINES) {
    for (const width of WIDTHS) {
      test(`${engineName} @ ${width}px — pending on load, no h-scroll, tappable, 16px inputs`, async () => {
        const engine = await engineType.launch();
        const ctx = await engine.newContext({
          ...devices[deviceName],
          viewport: { width, height: 780 },
        });
        const page = await ctx.newPage();
        await seedReturningBrowser(page);
        const stub = await stubEdgar(page);
        stub.state.status = 'VERIFYING';

        // 0. PROVE the engine is really what the test name claims. An earlier
        // version of this block was titled "iPhone 13 (WebKit)" but ran on the
        // chromium project -- a green test that never touched WebKit. A name is
        // not evidence, so assert the user agent itself.
        const ua = await page.evaluate(() => navigator.userAgent);
        if (engineName === 'WebKit') {
          expect(ua, 'WebKit must not be Chromium in disguise').toContain('AppleWebKit');
          expect(ua, 'WebKit must not report Chrome').not.toMatch(/Chrome\//);
        } else {
          expect(ua, 'Chromium must report Chrome').toMatch(/Chrome\//);
        }

        await page.goto(WL_PATH);

        // 1. pending state on load (not the form)
        await expect(page.locator('#wl-verify-state')).toBeVisible();
        await expect(page.locator('#wl-auth-form')).toBeHidden();

        // 2. no horizontal scroll
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `no horizontal scroll at ${width}px`).toBeLessThanOrEqual(1);

        // 3. tap target >= 44px (KAN-232 gate)
        const btn = page.locator('#wl-verify-check');
        await expect(btn).toBeVisible();
        const box = await btn.boundingBox();
        expect(box, 'Check Status must have a measurable box').not.toBeNull();
        expect(box!.height, 'tap target height >= 44px').toBeGreaterThanOrEqual(44);
        expect(box!.width, 'tap target width >= 44px').toBeGreaterThanOrEqual(44);

        // 4. polling actually started
        await expect.poll(() => stub.calls.status.length, { timeout: 20000 }).toBeGreaterThan(0);
        expect(stub.calls.register, 'loading must never re-register').toBe(0);

        await test.info().attach(`pending-${engineName}-${width}.png`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });

        // 5. input font-size >= 16px (iOS zoom-on-focus gate) -- fresh browser shows the form
        const ctx2 = await engine.newContext({
          ...devices[deviceName],
          viewport: { width, height: 780 },
        });
        const p2 = await ctx2.newPage();
        await p2.goto(WL_PATH);
        const emailInput = p2.locator('#wl-email');
        await expect(emailInput).toBeVisible();
        const fontSize = await emailInput.evaluate(
          (el) => parseFloat(getComputedStyle(el).fontSize),
        );
        expect(fontSize, 'email input font-size >= 16px to stop iOS zoom').toBeGreaterThanOrEqual(16);

        await test.info().attach(`form-${engineName}-${width}.png`, {
          body: await p2.screenshot(),
          contentType: 'image/png',
        });

        await ctx2.close();
        await ctx.close();
        await engine.close();
      });
    }
  }
});

/**
 * KAN-234 (rescoped) — in-app webview HARD BLOCK, decided Gary via Envoy.
 *
 * A link opened inside Gmail / Instagram / Facebook's in-app browser runs in a
 * storage sandbox that is not the user's real Safari or Chrome. A key minted
 * there can never verify, because the emailed link opens in the REAL browser
 * with a DIFFERENT keystore -- so the user loops on "check your email" and an
 * orphaned key is left behind.
 *
 * The ordering is the specification, not an implementation detail: the guard
 * must run BEFORE ensureKeypair(). A block that runs after minting still leaves
 * the orphan and merely explains it afterwards. So these tests do not assert on
 * copy -- they trap crypto.subtle.generateKey and require ZERO calls.
 */
const GMAIL_IOS_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/283.0.58  Mobile/15E148 Safari/604.1';
const GMAIL_ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36; wv';
const INSTAGRAM_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 309.0.0.32.116 (iPhone14,5; iOS 17_0; en_US; en-US; scale=3.00; 1170x2532; 506851671)';

test.describe('KAN-234 webview guard: block BEFORE any key is minted', () => {
  test.describe('Gmail iOS webview', () => {
    test.use({ userAgent: GMAIL_IOS_UA, viewport: { width: 390, height: 844 } });

    test('fresh storage: shows the notice, hides the form, mints NO key, calls nothing', async ({ page }) => {
      await countKeyGeneration(page);
      const stub = await stubEdgar(page);

      await page.goto(WL_PATH);

      await expect(page.locator('#wl-auth-webview')).toBeVisible();
      await expect(page.locator('#wl-auth-form')).toBeHidden();
      await expect(page.locator('#wl-verify-state')).toBeHidden();

      // THE assertion. Unit-passing code that mints then blocks would pass
      // every visual check above and still be the original bug.
      expect(await keygens(page)).toBe(0);

      // A blocked browser must not touch Edgar at all -- no status poll, no
      // registration, no verification email fired from a sandbox.
      expect(stub.calls.status).toHaveLength(0);
      expect(stub.calls.register).toBe(0);

      // Mobile gate: no horizontal scroll at 390px.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    });

    test('a returning browser with a REAL key is still blocked and still mints nothing', async ({ page }) => {
      await countKeyGeneration(page);
      const stub = await stubEdgar(page);
      await seedReturningBrowser(page);

      await page.goto(WL_PATH);

      await expect(page.locator('#wl-auth-webview')).toBeVisible();
      await expect(page.locator('#wl-verify-state')).toBeHidden();
      expect(await keygens(page)).toBe(0);
      // The existing key must NOT be polled: polling here would resolve to
      // ACTIVE and let the user into a gallery parked in a throwaway sandbox.
      expect(stub.calls.status).toHaveLength(0);
    });
  });

  test.describe('Gmail Android webview', () => {
    test.use({ userAgent: GMAIL_ANDROID_UA, viewport: { width: 390, height: 844 } });

    test('blocked, no key, no Edgar call', async ({ page }) => {
      await countKeyGeneration(page);
      const stub = await stubEdgar(page);
      await page.goto(WL_PATH);
      await expect(page.locator('#wl-auth-webview')).toBeVisible();
      await expect(page.locator('#wl-auth-form')).toBeHidden();
      expect(await keygens(page)).toBe(0);
      expect(stub.calls.status).toHaveLength(0);
    });
  });

  test.describe('Instagram in-app browser', () => {
    test.use({ userAgent: INSTAGRAM_UA, viewport: { width: 360, height: 800 } });

    test('blocked, no key, no Edgar call', async ({ page }) => {
      await countKeyGeneration(page);
      const stub = await stubEdgar(page);
      await page.goto(WL_PATH);
      await expect(page.locator('#wl-auth-webview')).toBeVisible();
      expect(await keygens(page)).toBe(0);
      expect(stub.calls.status).toHaveLength(0);
    });
  });

  /**
   * The false-positive guard. If the detection regex is too greedy it blocks
   * real browsers and every returning user is locked out -- a worse failure
   * than the bug being fixed.
   */
  test.describe('real mobile Safari must NOT be blocked', () => {
    test.use({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      viewport: { width: 390, height: 844 },
    });

    test('form shown, notice hidden, key minted normally', async ({ page }) => {
      await countKeyGeneration(page);
      await stubEdgar(page);
      await page.goto(WL_PATH);
      await expect(page.locator('#wl-auth-form')).toBeVisible();
      await expect(page.locator('#wl-auth-webview')).toBeHidden();

      // POSITIVE CONTROL for every `keygens === 0` above. If the counter were
      // silently broken, all those zero-assertions would pass for the wrong
      // reason and prove nothing. A real browser in fresh storage MUST mint.
      expect(await keygens(page)).toBeGreaterThan(0);
    });
  });

  test.describe('real Android Chrome must NOT be blocked', () => {
    test.use({
      userAgent:
        'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36',
      viewport: { width: 390, height: 844 },
    });

    test('form shown, notice hidden', async ({ page }) => {
      await stubEdgar(page);
      await page.goto(WL_PATH);
      await expect(page.locator('#wl-auth-form')).toBeVisible();
      await expect(page.locator('#wl-auth-webview')).toBeHidden();
    });
  });
});
