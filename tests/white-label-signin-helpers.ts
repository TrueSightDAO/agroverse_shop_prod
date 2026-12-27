/**
 * Shared harness for the white-label sign-in specs.
 *
 * Extracted so the engine-specific specs (Chromium + genuine WebKit) drive
 * IDENTICAL stubs. Two copies of a stub drift, and a stub that drifts makes a
 * green test meaningless.
 */
import { generateKeyPairSync } from 'node:crypto';

export const WL_PATH = '/custom-chocolate-bars/index.html';
export const EDGAR = 'https://edgar.truesight.me';

/**
 * A REAL RSA-2048 keypair whose SPKI base64 contains BOTH '+' and '/'.
 *
 * Both matter. '+' is the character that decodes to a space and caused the
 * silent NONE; '/' is more common in base64 and would still slip past an
 * assertion that only looked for %2B. Generating (rather than hardcoding) also
 * guarantees the private half is present: the dao-client's loadKeyPair()
 * returns a pair only when BOTH localStorage keys exist, otherwise client
 * .publicKey becomes '' and the page mints a fresh key -- which would make the
 * "zero keygen" assertions pass for the wrong reason.
 */
export function makeKeypairWithBothChars(): { publicKey: string; privateKey: string } {
  for (let i = 0; i < 500; i += 1) {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const priv = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
    if (pub.includes('+') && pub.includes('/')) return { publicKey: pub, privateKey: priv };
  }
  throw new Error('could not generate an RSA key whose SPKI contains both + and /');
}

export const FIXTURE = makeKeypairWithBothChars();
export const PK = FIXTURE.publicKey;
export const SK = FIXTURE.privateKey;
export const EMAIL = 'uat+kan233@truesight.me';

export type Stub = {
  calls: { status: string[]; register: number };
  /** Mutable so a test can flip pending -> ACTIVE mid-flow. */
  state: { status: string; failFirst: number };
};

/**
 * Stub Edgar. Records every outbound call so we can assert on encoding and on
 * the ABSENCE of a registration POST -- the two things that actually regressed.
 * The POST body must satisfy BOTH conditions parseEmailRegistrationFixed()
 * checks: body.signature_verification === 'success' AND an emailRegistration
 * object with applicable/ok/event, or the UI treats success as failure.
 */
export async function stubEdgar(page: import('@playwright/test').Page): Promise<Stub> {
  const stub: Stub = { calls: { status: [], register: 0 }, state: { status: 'VERIFYING', failFirst: 0 } };
  let n = 0;
  await page.route(`${EDGAR}/**`, async (route) => {
    const url = route.request().url();
    if (url.includes('/dao/email_registration_status')) {
      stub.calls.status.push(url);
      n += 1;
      if (n <= stub.state.failFirst) {
        return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: stub.state.status, email_last_sent: null, resend_available_in_s: 0 }),
      });
    }
    if (url.includes('/dao/submit_contribution')) {
      const body = route.request().postData() ?? '';
      if (body.includes('EMAIL REGISTERED EVENT')) stub.calls.register += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          signature_verification: 'success',
          emailRegistration: { applicable: true, ok: true, event: 'EMAIL REGISTERED', status: 'pending_verification' },
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  return stub;
}

/** Count real minting, so "no key was generated" is proven rather than assumed. */
export async function countKeyGeneration(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.__keygenCalls = 0;
    const orig = w.crypto.subtle.generateKey.bind(w.crypto.subtle);
    w.crypto.subtle.generateKey = (...args: unknown[]) => {
      w.__keygenCalls += 1;
      return orig(...args);
    };
  });
}

/** Seed a genuine keypair + stored email BEFORE load (publicKey is read in the constructor). */
export async function seedReturningBrowser(page: import('@playwright/test').Page) {
  await page.addInitScript(
    ([pk, sk, email]) => {
      localStorage.setItem('publicKey', pk);
      localStorage.setItem('privateKey', sk);
      localStorage.setItem('agroverse_wl_email', email);
    },
    [PK, SK, EMAIL] as const,
  );
}

export const keygens = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as any).__keygenCalls ?? 0); // eslint-disable-line @typescript-eslint/no-explicit-any
