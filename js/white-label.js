(function() {
  'use strict';

  var EDGAR_BASE = 'https://edgar.truesight.me';
  // Custom bars and corporate gifting (Gary 2026-12-24): $20/bar, design
  // included, no minimum. Keep in step with js/products.js and the qty
  // options in white-label/index.html.
  var UNIT_PRICE = 20;
  // Kept in sync with js/config.js's GOOGLE_SCRIPT_URL by hand (this file
  // doesn't load config.js's value for this constant) -- see the comment
  // there re: the 2026-07-17 stale-deployment-ID incident before assuming
  // this URL is still correct.
  var GAS_CHECKOUT = 'https://script.google.com/macros/s/AKfycbwNfYeWKDnWGblvrs0VE-WYvzo8voMSIOdxBkaH7SJlRKJTyU_l_Gn4UIFZkQijUq6J/exec';
  var GH_REPO = 'TrueSightDAO/agroverse-designs';
  // KAN-327: agroverse-designs is private. The page never reads GitHub directly:
  // Edgar lists the signer's own designs (signed request) and serves each PNG
  // through a short-lived signed URL. GH_REPO is only the upload destination.

  // agroverse_shop_checkout.gs already branches its Stripe key (test vs live)
  // on this exact value -- js/checkout.js (the main cart) already sends it.
  // white-label.js hit the same GAS endpoint but never passed it, so it
  // silently used the LIVE key on beta and localhost. js/config.js already
  // computes the right value per-hostname (beta.agroverse.shop and
  // localhost/127.0.0.1 -> 'development' -> Stripe test key); this just
  // reads it. Falls back to 'production' (safe default) if config.js
  // somehow isn't loaded, matching the GAS script's own default.
  function gasEnvironment() {
    return (window.AGROVERSE_CONFIG && window.AGROVERSE_CONFIG.environment) || 'production';
  }

  var client = new DaoClient({
    edgarBase: EDGAR_BASE,
    publicKeyKey: 'publicKey',
    privateKeyKey: 'privateKey'
  });

  var selectedDesign = null;

  // ─── EMAIL REGISTRATION/VERIFICATION (bypasses a dao-client parsing bug) ──
  //
  // dao-client@1.1.0-rc.4's parseEmailRegistration() reads body.email_registration
  // (snake_case), but Edgar's actual /dao/submit_contribution response embeds
  // this data as body.emailRegistration (camelCase) -- confirmed live against
  // production (2026-07-16): a real registration + verification with
  // admin+claude@truesight.me activated correctly server-side (Contributors
  // Digital Signatures row flipped to ACTIVE, confirmed by re-clicking the
  // same link and getting {"already_consumed":true}), but the frontend never
  // saw it because result.emailRegistration was always undefined. Every
  // consumer of client.registerEmail()/verifyEmail() has this bug (also
  // affects oracle); this is a local workaround, not a fix to the shared
  // library, because publishing a new dao-client version is a separate,
  // wider-blast-radius change. See CONTEXT_UPDATES.md for the full writeup.
  //
  // client.sign() (not client.submitEvent()) is used deliberately: it's the
  // one public dao-client method that signs without also parsing/consuming
  // the response, so we read Edgar's raw JSON ourselves. Timestamp is
  // injected manually for the same reason as the upload flow (B4) --
  // client.sign() uses the legacy non-Timestamp payload builder.
  function parseEmailRegistrationFixed(body) {
    var er = body && body.emailRegistration;
    if (!er || !er.applicable) return undefined;
    var status = 'not_applicable';
    if (er.ok === true) {
      if (er.activated === true) status = 'activated';
      else if (er.already_consumed === true) status = 'already_consumed';
      else if (er.event === 'EMAIL_REGISTERED') status = 'pending_verification';
    } else if (er.ok === false) {
      if (/different device/i.test(er.error || '')) status = 'pubkey_mismatch';
      else if (/not found|no matching/i.test(er.error || '')) status = 'not_found';
    }
    return { status: status, contributorEmail: er.email, error: er.error };
  }

  async function submitEmailEvent(eventName, fields) {
    var signResult = await client.sign(eventName, Object.assign({ Timestamp: new Date().toISOString() }, fields));
    var formData = new FormData();
    formData.append('text', signResult.shareText);
    var resp = await fetch(EDGAR_BASE + '/dao/submit_contribution', { method: 'POST', body: formData });
    var body = await resp.json().catch(function() { return {}; });
    var er = parseEmailRegistrationFixed(body);
    return {
      ok: body.signature_verification === 'success',
      error: (er && er.error) || body.error,
      emailRegistration: er
    };
  }

  function registerEmailFixed(email) {
    return submitEmailEvent('EMAIL REGISTERED EVENT', { Email: email });
  }

  function verifyEmailFixed(email, vk) {
    return submitEmailEvent('EMAIL VERIFICATION EVENT', { Email: email, 'Verification Key': vk });
  }

  // ─── EMAIL HELPERS ─────────────────────────────────────────────────

  // ─── SHARED BROWSER IDENTITY ────────────────────────────────────
  //
  // "Verify this browser" (see GLOSSARY.md) binds a KEYPAIR to a browser, but
  // each page caches the address under its own localStorage key. The keypair
  // already reconciles itself across pages -- saveKeyPair() dual-writes both
  // naming schemes and loadKeyPair() migrates either direction -- so the only
  // thing that did NOT cross a page boundary was the cached email. Without
  // this, a browser verified on /my-trees/ still saw the sign-in form here,
  // because initAuth() needs BOTH a key and an email to know it has registered
  // before, and Edgar would have answered ACTIVE for the key it already held.
  //
  // The email is a UI hint only. Whether the visitor is verified is always
  // decided by Edgar against the keypair; this never substitutes for that.
  var SHARED_EMAIL_KEYS = ['agroverse_my_trees_email'];

  // Adopt an address another page already stored for this same browser.
  function adoptSharedBrowserIdentity() {
    if (getEmail()) return;
    for (var i = 0; i < SHARED_EMAIL_KEYS.length; i++) {
      var shared = localStorage.getItem(SHARED_EMAIL_KEYS[i]);
      if (shared) {
        setEmail(shared);
        return;
      }
    }
  }

  // Give other pages the address this keypair just proved it owns.
  function publishSharedBrowserIdentity() {
    var email = getEmail();
    if (!email) return;
    for (var i = 0; i < SHARED_EMAIL_KEYS.length; i++) {
      if (localStorage.getItem(SHARED_EMAIL_KEYS[i]) !== email) {
        localStorage.setItem(SHARED_EMAIL_KEYS[i], email);
      }
    }
  }

  function getEmail() {
    return localStorage.getItem('agroverse_wl_email') || '';
  }

  function setEmail(email) {
    localStorage.setItem('agroverse_wl_email', email);
  }

  async function emailHash() {
    var email = getEmail();
    if (!email) return '';
    var enc = new TextEncoder();
    var hash = await crypto.subtle.digest('SHA-256', enc.encode(email.toLowerCase().trim()));
    return Array.from(new Uint8Array(hash)).map(function(b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  // ─── UI HELPERS ────────────────────────────────────────────────────

  function show(id) { var el = document.getElementById(id); if (el) el.style.display = ''; }
  function hide(id) { var el = document.getElementById(id); if (el) el.style.display = 'none'; }
  function error(id, msg) {
    var el = document.getElementById(id);
    if (el) { el.textContent = msg; el.style.display = ''; }
  }

  // Single owner of #wl-verify-msg. Every writer goes through here, so no
  // caller can leave the element in a shape another caller depends on —
  // that coupling is what made the registration handler crash (B1).
  function verifyMessage(text) {
    document.getElementById('wl-verify-msg').textContent = text;
  }

  // Same element, but with the address emphasised. Built from DOM nodes rather
  // than innerHTML so a hostile address can't inject markup.
  function verifyMessageSentTo(email) {
    var msg = document.getElementById('wl-verify-msg');
    msg.textContent = '';
    var lead = document.createElement('strong');
    lead.textContent = 'Check your inbox.';
    var addr = document.createElement('strong');
    addr.textContent = email;
    msg.appendChild(lead);
    msg.appendChild(document.createTextNode(' We sent a verification link to '));
    msg.appendChild(addr);
    msg.appendChild(document.createTextNode('. Click it to activate your key and reach your designs.'));
    // Verification is tied to the key held by THIS browser -- clicking the
    // link on a different device/browser/profile generates a fresh key that
    // won't match, and verification fails (see verifyFromEmailLink()'s
    // pubkey_mismatch branch). State this up front rather than let people
    // discover it as an unexplained failure.
    var tip = document.createElement('em');
    tip.className = 'wl-verify-tip';
    tip.textContent = 'Open the link on this same device and browser.';
    msg.appendChild(document.createElement('br'));
    msg.appendChild(tip);
  }

  // ─── KEYPAIR ────────────────────────────────────────────────────────

  async function ensureKeypair() {
    if (client.publicKey) return client.publicKey;
    var kp = await client.generateKeyPair();
    return kp.publicKey;
  }

  // ─── IN-APP WEBVIEW GUARD ───────────────────────────────────────
  // A link opened inside Gmail / Instagram / Facebook / LinkedIn's in-app
  // browser runs in a storage sandbox that is NOT the user's real Safari or
  // Chrome. A key minted here can never verify: the emailed link opens in the
  // real browser, which has a different keystore, so the user sits in an
  // endless "check your email" loop and leaves an orphaned key behind.
  //
  // The guard MUST run before ensureKeypair(). Detecting the webview after the
  // key exists is the same bug with extra steps -- it still mints the orphan
  // and only then explains it. That ordering is the whole point, and it is
  // asserted directly: a test traps key generation and requires zero calls.
  //
  // Gmail on iOS reports a UA indistinguishable from real Safari, but it
  // injects GSA/ into it -- which is the only reason this is detectable at all.
  function isInAppWebView() {
    var ua = navigator.userAgent || '';
    // Android webviews end with "; wv" and NO closing paren, while some
    // variants write "wv)". Requiring the paren (as this did first) silently
    // missed every Gmail-Android link -- a false NEGATIVE, which fails open and
    // is worse than a false positive because the block just never renders.
    if (/FBAN|FBAV|FB_IAB|Instagram|Line\/|Twitter|LinkedInApp|MicroMessenger|Snapchat|Pinterest|musical_ly|BytedanceWebview|GSA\/|;\s*wv\b/i.test(ua)) {
      return true;
    }

    // iOS in-app webviews are indistinguishable by POSITIVE marker: the Gmail
    // iOS webview sends no "; wv", no "GSA/", no "FBAN" -- it sends a UA that
    // is simply real Safari MINUS two tokens. That absence is the signal.
    //
    //   real iOS Safari  ... Version/17.0 Mobile/15E148 Safari/604.1   (both)
    //   Gmail iOS        ... Mobile/15E148                             (neither)
    //
    // So on an iOS platform, WebKit present but the Safari product/version
    // tokens absent, means an embedded webview. This was a real false negative:
    // the positive-marker-only rule let every Gmail-iOS link straight through,
    // and Gmail-iOS is the single most common way these links get opened.
    //
    // Third-party iOS browsers are explicitly spared: Chrome (CriOS),
    // Firefox (FxiOS), Edge (EdgiOS) and Opera (OPiOS) have their own
    // persistent storage, so blocking them would be a false POSITIVE that
    // breaks a browser that would have worked.
    var isIOS = /iPhone|iPad|iPod/i.test(ua);
    if (isIOS && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)) {
      if (!/Safari\//.test(ua) || !/Version\//.test(ua)) {
        return true;
      }
    }
    return false;
  }

  // ─── AUTH FLOW ─────────────────────────────────────────────────────

  async function initAuth() {
    // Guard FIRST, before any key is minted and before any Edgar call.
    if (isInAppWebView()) {
      show('wl-auth');
      hide('wl-auth-form');
      hide('wl-verify-state');
      hide('wl-auth-error');
      show('wl-auth-webview');
      return;
    }
    await ensureKeypair();
    adoptSharedBrowserIdentity();
    if (client.publicKey && getEmail()) {
      // This browser holds a key AND an email was stored, so it has registered
      // before. Polling is the only safe way to learn whether the emailed link
      // was clicked: re-submitting [EMAIL REGISTERED EVENT] here would fire a
      // fresh verification email on EVERY page load. Show the verify state
      // immediately -- not an email form the user does not need -- and let
      // polling resolve a key that is already ACTIVE to the gallery.
      show('wl-auth');
      hide('wl-auth-form');
      verifyMessageSentTo(getEmail());
      show('wl-verify-state');
      document.getElementById('wl-verify-check').style.display = '';
      startStatusPolling(true);
      return;
    }
    show('wl-auth');
    document.getElementById('wl-verify-check').style.display = 'none';
    show('wl-auth-form');
  }

  async function handleAuth() {
    var email = document.getElementById('wl-email').value.trim();
    if (!email || email.indexOf('@') === -1) {
      error('wl-auth-error', 'Please enter a valid email address.');
      return;
    }

    var btn = document.getElementById('wl-auth-btn');
    var btnIdleText = btn.textContent;
    // Keypair generation (first run) plus the Edgar round-trip take a
    // couple of seconds with nothing else on screen but a greyed button --
    // felt like a freeze. Say what's happening immediately, not just "disabled".
    btn.disabled = true;
    btn.textContent = 'Sending…';
    hide('wl-auth-error');

    try {
      await ensureKeypair();
      setEmail(email);

      var result = await registerEmailFixed(email);

      if (!result.ok) {
        error('wl-auth-error', result.error || 'Registration failed. Try again.');
        btn.disabled = false;
        btn.textContent = btnIdleText;
        return;
      }

      var er = result.emailRegistration;
      if (er && er.status === 'activated') {
        showGallery();
        return;
      }

      hide('wl-auth-form');
      verifyMessageSentTo(email);
      show('wl-verify-state');
      document.getElementById('wl-verify-check').style.display = '';
    } catch (e) {
      // Re-show the form: the error element lives outside it, but the retry
      // button lives inside, and a hidden form leaves the user with no way back.
      show('wl-auth-form');
      hide('wl-verify-state');
      error('wl-auth-error', 'Error: ' + e.message);
      btn.disabled = false;
      btn.textContent = btnIdleText;
    }
  }

  document.getElementById('wl-auth-btn').addEventListener('click', handleAuth);
  document.getElementById('wl-email').addEventListener('keydown', function(e) {
    if (e.key === 'Enter') { e.preventDefault(); handleAuth(); }
  });

  // ─── SIGN-IN STATUS POLLING (KAN-233 shop half) ────────────────────
  //
  // "Check Status" used to re-submit [EMAIL REGISTERED EVENT] on every press.
  // Server-side that re-submit re-ran registration and fired a FRESH
  // verification email each time, so a user who had already clicked their link
  // got another email instead of their gallery. It now polls a read-only
  // endpoint and never writes anything.
  //
  // encodeURIComponent(publicKey) is NOT optional. An RSA SPKI public key is
  // ~392 base64 chars and typically contains several '+'; in a query string
  // '+' is decoded to a SPACE server-side, so an unencoded key matches no
  // signature row and the endpoint answers 200 {"status":"NONE"} forever. That
  // is a silent wrong answer with no error to catch -- confirmed live against
  // edgar.truesight.me on 2026-12-10 (same key: unencoded -> NONE, encoded ->
  // VERIFYING). Pinned by tests/white-label-signin-status.spec.ts.
  var STATUS_POLL_FIRST_MS = 3000;   // first poll interval
  var STATUS_POLL_MAX_MS = 10000;    // backoff ceiling
  var STATUS_POLL_STOP_MS = 120000;  // ~2 min, then hand control back

  var statusPollTimer = null;
  var statusPollStartedAt = 0;
  var statusPollDelay = STATUS_POLL_FIRST_MS;

  function stopStatusPolling() {
    if (statusPollTimer) { clearTimeout(statusPollTimer); statusPollTimer = null; }
  }

  function setCheckBusy(busy) {
    var btn = document.getElementById('wl-verify-check');
    if (!btn) return;
    btn.disabled = !!busy;
    btn.textContent = busy ? 'Checking…' : 'Check again';
  }

  // Read-only. Returns a normalised status; never throws.
  async function fetchSignInStatus(publicKey) {
    var url = EDGAR_BASE + '/dao/email_registration_status?public_key=' +
      encodeURIComponent(publicKey);
    var resp = await fetch(url, { method: 'GET', headers: { Accept: 'application/json' } });
    var body = await resp.json().catch(function() { return {}; });
    if (!resp.ok) {
      return { status: 'ERROR', error: body.error || ('HTTP ' + resp.status) };
    }
    return {
      status: (body.status || 'NONE').toUpperCase(),
      emailLastSent: body.email_last_sent || null,
      resendAvailableInS: body.resend_available_in_s || 0
    };
  }

  // NONE and NO_KEY both end the same way: polling cannot resolve this, and the
  // only way forward is re-entering the email. initAuth() hides #wl-auth-form
  // for a returning browser, so copy that says "sign in above" pointed at a form
  // that was not on screen. Put the form back, prefill the address we already
  // hold, and write the explanation to #wl-auth-error -- #wl-verify-error lives
  // INSIDE the state being hidden, so a message written there vanishes with it.
  function revealSignInForm(message) {
    stopStatusPolling();
    setCheckBusy(false);
    hide('wl-verify-state');
    document.getElementById('wl-verify-check').style.display = 'none';
    var email = getEmail();
    var input = document.getElementById('wl-email');
    if (input && email && !input.value) input.value = email;
    show('wl-auth-form');
    error('wl-auth-error', message);
  }

  // One poll. Never generates a keypair, never POSTs -- only reads.
  async function pollSignInStatusOnce() {
    var pk = client.publicKey;
    if (!pk) {
      // No key in THIS browser. There is nothing to ask Edgar about, and
      // generating one here would create a throwaway identity and orphan the
      // real key (the Gmail in-app webview has storage isolated from Safari).
      // So: say so, and make no network call at all.
      revealSignInForm(
        'This browser has no sign-in key. Open the link in the same browser ' +
        'you registered with, or sign in again with your email address.');
      return 'NO_KEY';
    }

    var result;
    try {
      result = await fetchSignInStatus(pk);
    } catch (e) {
      result = { status: 'ERROR', error: e.message };
    }

    if (result.status === 'ACTIVE') {
      stopStatusPolling();
      setCheckBusy(false);
      hide('wl-verify-error');
      publishSharedBrowserIdentity();
      showGallery();
      return 'ACTIVE';
    }
    if (result.status === 'NONE') {
      // This key is not registered server-side (different browser, or the
      // registration never landed). Polling cannot resolve that by itself.
      revealSignInForm(
        'This browser is not registered yet. Sign in with your email address to ' +
        'send yourself a fresh link.');
      return 'NONE';
    }
    if (result.status === 'ERROR') {
      error('wl-verify-error', 'Could not reach the server: ' + result.error);
    } else {
      error('wl-verify-error',
        'Still pending. Check your inbox and click the verification link.');
    }
    return result.status;
  }

  async function statusPollTick() {
    var status = await pollSignInStatusOnce();
    if (status === 'ACTIVE' || status === 'NONE' || status === 'NO_KEY') return;
    statusPollDelay = STATUS_POLL_MAX_MS; // 3s first, then every 10s
    scheduleStatusPoll();
  }

  function scheduleStatusPoll() {
    if (Date.now() - statusPollStartedAt >= STATUS_POLL_STOP_MS) {
      stopStatusPolling();
      setCheckBusy(false);
      error('wl-verify-error',
        'Still not verified. Click the link in your email, then press "Check again".');
      return;
    }
    statusPollTimer = setTimeout(statusPollTick, statusPollDelay);
  }

  // `immediate` is for page load: a returning user on a browser that already
  // holds a key should get the answer now rather than after the 3s first
  // interval, and a verified one must not flash "still pending" on the way.
  function startStatusPolling(immediate) {
    stopStatusPolling();
    statusPollStartedAt = Date.now();
    statusPollDelay = STATUS_POLL_FIRST_MS;
    hide('wl-verify-error');
    setCheckBusy(true);
    if (immediate) { statusPollTick(); return; }
    scheduleStatusPoll();
  }

  document.getElementById('wl-verify-check').addEventListener('click', function() {
    startStatusPolling();
  });

  // ─── VERIFY REDIRECT ───────────────────────────────────────────────

  async function verifyFromEmailLink(email, vk) {
    show('wl-auth');
    hide('wl-auth-form');
    show('wl-verify-state');
    document.getElementById('wl-verify-check').style.display = 'none';
    verifyMessage('Verifying your email…');
    setEmail(email);

    try {
      await ensureKeypair();
      var result = await verifyEmailFixed(email, vk);
      var erStatus = result.emailRegistration && result.emailRegistration.status;

      // already_consumed means this exact link was already used successfully
      // (e.g. a double-click, or revisiting the email) -- the key IS active,
      // so treat it the same as activated rather than showing a failure for
      // something that already worked. Matches oracle's handling.
      if (result.ok && (erStatus === 'activated' || erStatus === 'already_consumed')) {
        history.replaceState(null, '', window.location.pathname);
        showGallery();
      } else {
        // Edgar's most common failure here is pubkey_mismatch (the link was
        // opened on a different device/browser than the one that
        // registered -- see verifyMessageSentTo()'s tip) and it already
        // returns a specific, actionable message for that. Surface it
        // instead of a generic string that leaves the real cause a mystery.
        verifyMessage(result.error || 'Verification did not succeed. Try registering again.');
        show('wl-auth-form');
      }
    } catch (e) {
      verifyMessage('Error: ' + e.message + '. Try registering again.');
      show('wl-auth-form');
    }
  }

  // ─── GALLERY (GitHub API directly) ──────────────────────────────────

  async function showGallery() {
    hide('wl-auth');
    hide('wl-verify-state');
    hide('wl-order');
    hide('wl-success');
    // P4: the marketing frame is for anonymous visitors only. A repeat
    // customer reordering shouldn't re-read the pitch under their own app.
    hide('wl-marketing-frame');
    show('wl-gallery');
    await loadGallery();
  }

  // Set right after a successful upload; consumed once by the next
  // loadGallery() to highlight the new card (B9) instead of a toast that's
  // already gone by the time the grid re-renders.
  var highlightDesignIdOnNextLoad = null;

  async function loadGallery() {
    var grid = document.getElementById('wl-gallery-grid');
    var empty = document.getElementById('wl-gallery-empty');
    grid.innerHTML = '';
    hide('wl-gallery-error');

    var eh = await emailHash();
    if (!eh) {
      empty.style.display = '';
      empty.textContent = 'Sign in to see your designs.';
      return;
    }

    try {
      var listed = await fetchMyDesigns();
      if (listed.error) { error('wl-gallery-error', listed.error); return; }
      var designs = listed.designs;

      // B7: first-run is the highest-intent moment on the page. Open the
      // drop zone by default instead of hiding it behind a button click.
      if (designs.length === 0) { empty.style.display = ''; openUploadPanel(); return; }
      empty.style.display = 'none';

      for (var j = 0; j < designs.length; j++) {
        var d = designs[j];
        var card = document.createElement('div');
        card.className = 'wl-design-card';
        if (d.design_id && d.design_id === highlightDesignIdOnNextLoad) {
          card.className += ' wl-design-card--new';
        }

        var img = document.createElement('img');
        img.className = 'wl-design-card-img';
        img.src = d.image_url;
        img.alt = d.filename || 'Design';
        img.loading = 'lazy';

        var info = document.createElement('div');
        info.className = 'wl-design-card-info';

        var name = document.createElement('p');
        name.className = 'wl-design-card-name';
        name.textContent = d.filename || 'Design ' + d.design_id.substring(0, 8);

        var meta = document.createElement('p');
        meta.className = 'wl-design-card-meta';
        var orderCount = (d.orders && d.orders.length) ? d.orders.length : 0;
        meta.textContent = (orderCount ? orderCount + ' past order' + (orderCount > 1 ? 's' : '') : 'No orders yet');

        var btn = document.createElement('button');
        btn.className = 'wl-btn wl-btn-primary';
        btn.textContent = 'Reorder';
        btn.addEventListener('click', (function(design) {
          return function() { showOrder(design); };
        })(d));

        info.appendChild(name);
        info.appendChild(meta);
        info.appendChild(btn);
        card.appendChild(img);
        card.appendChild(info);
        grid.appendChild(card);
      }
      highlightDesignIdOnNextLoad = null;
    } catch(e) {
      error('wl-gallery-error', 'Could not load designs: ' + e.message);
    }
  }

  // KAN-327: the signer's own designs from Edgar, newest first. Each design gets
  // image_url (a 1-hour signed Edgar URL, used for <img>, the preview and Stripe's
  // line-item image) and file_url (the permanent GitHub location, readable only by
  // TrueSightDAO members, stored in the Stripe metadata for fulfilment).
  async function fetchMyDesigns() {
    var signed = await client.sign('DESIGNS LIST REQUEST', { Timestamp: new Date().toISOString() });
    var fd = new FormData();
    fd.append('text', signed.shareText);
    var resp = await fetch(EDGAR_BASE + '/dao/designs/list', { method: 'POST', body: fd });
    var body = await resp.json().catch(function() { return {}; });
    if (resp.status === 403) {
      return { error: 'Finish verifying your email to see your designs.' };
    }
    if (!resp.ok || body.status !== 'ok') {
      return { error: 'Could not load designs.' };
    }
    var designs = (body.designs || []).map(function(d) {
      var path = (d.image_path || '').split('?')[0];
      d.image_url = EDGAR_BASE + d.image_path;
      d.file_url = 'https://github.com/' + GH_REPO + '/blob/main/designs/' +
        path.split('/').slice(-2).join('/');
      return d;
    });
    return { designs: designs };
  }

  // ─── UPLOAD (via submit_contribution) ───────────────────────────────

  function validateImageDimensions(file) {
    return new Promise(function(resolve, reject) {
      var reader = new FileReader();
      reader.onload = function(e) {
        var img = document.createElement('img');
        img.onload = function() {
          if (img.naturalWidth !== 600 || img.naturalHeight !== 1200) {
            reject('Image must be exactly 600x1200px (2"x4" portrait at 300 DPI). Got ' + img.naturalWidth + 'x' + img.naturalHeight + 'px.');
            return;
          }
          resolve({ dataUrl: img.src, width: img.naturalWidth, height: img.naturalHeight });
        };
        img.onerror = function() { reject('Cannot read image file.'); };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  // Q5: no branded artboard exists yet. Generates a correctly-dimensioned
  // blank guide client-side (safe-area margin + centreline) so first-run
  // isn't a wall with no way to produce a conforming file. Replace with a
  // designed asset from Gary when one exists.
  function downloadTemplate() {
    var canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 1200;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 600, 1200);
    ctx.strokeStyle = '#c0392b';
    ctx.setLineDash([10, 8]);
    ctx.lineWidth = 2;
    ctx.strokeRect(30, 30, 540, 1140); // safe-area margin guide
    ctx.setLineDash([]);
    ctx.fillStyle = '#999999';
    ctx.font = '24px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('600 x 1200px — 2"x4" at 300 DPI', 300, 600);
    ctx.fillText('keep key art inside the dashed line', 300, 636);
    canvas.toBlob(function(blob) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'agroverse-white-label-template-600x1200.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }, 'image/png');
  }
  document.getElementById('wl-download-template').addEventListener('click', downloadTemplate);

  // B7: open-by-default on an empty gallery. Reused by wl-upload-btn's
  // manual toggle so both paths land in the same state.
  function openUploadPanel() {
    document.getElementById('wl-upload-panel').style.display = '';
  }

  document.getElementById('wl-upload-btn').addEventListener('click', function() {
    var panel = document.getElementById('wl-upload-panel');
    panel.style.display = panel.style.display === 'none' ? '' : 'none';
  });

  var dropZone = document.getElementById('wl-drop-zone');
  dropZone.addEventListener('click', function() { document.getElementById('wl-design-file').click(); });
  dropZone.addEventListener('dragover', function(e) { e.preventDefault(); });
  dropZone.addEventListener('drop', function(e) {
    e.preventDefault();
    var file = e.dataTransfer.files[0];
    if (file) handleDesignFile(file);
  });

  document.getElementById('wl-design-file').addEventListener('change', function(e) {
    var file = e.target.files[0];
    if (file) handleDesignFile(file);
  });

  var pendingDesignFile = null;
  var pendingBadFile = null; // held for the auto-fit escape hatch

  // KAN-334: "On the bar" scene previews (js/white-label-preview.js). Optional:
  // if that script is missing the flat image is still shown, so nothing breaks.
  // Hero CTA: jump to the email form and focus it (the form sits below the pitch).
  var heroCta = document.getElementById('wl-hero-cta');
  if (heroCta) heroCta.addEventListener('click', function (e) {
    var auth = document.getElementById('wl-auth');
    if (!auth || auth.style.display === 'none') return; // signed in: nothing to jump to
    e.preventDefault();
    auth.scrollIntoView({ behavior: 'smooth', block: 'start' });
    var email = document.getElementById('wl-email');
    if (email) setTimeout(function () { email.focus({ preventScroll: true }); }, 450);
  });

  var uploadScene = window.WLPreview ? window.WLPreview.mount(document.getElementById('wl-upload-scene')) : null;
  var orderScene = window.WLPreview ? window.WLPreview.mount(document.getElementById('wl-order-scene')) : null;

  // KAN-328: the studio editor. Any PNG/JPEG goes in, cover-fitted to the
  // 2"x4" label; the customer positions it and adds a logo and two text lines.
  // "On the bar" follows the editor live. Without the editor script the page
  // keeps the old exact-size flow.
  var editor = null;
  var sceneTimer = null;
  var sceneUrl = null;

  function refreshSceneFromEditor() {
    clearTimeout(sceneTimer);
    sceneTimer = setTimeout(function () {
      if (!editor || !uploadScene) return;
      editor.exportPNG().then(function (blob) {
        if (sceneUrl) URL.revokeObjectURL(sceneUrl);
        sceneUrl = URL.createObjectURL(blob);
        uploadScene.setArt(sceneUrl);
      }).catch(function () {});
    }, 250);
  }

  function getEditor() {
    if (!editor && window.WLEditor) {
      var host = document.getElementById('wl-upload-editor');
      editor = window.WLEditor.mount(host, { onChange: refreshSceneFromEditor });
      host.style.display = '';
      hide('wl-upload-flat');
    }
    return editor;
  }

  function showPreview(file) {
    pendingDesignFile = file;
    var reader = new FileReader();
    reader.onload = function(e) {
      document.getElementById('wl-upload-preview-img').src = e.target.result;
      var ed = getEditor();
      if (ed) {
        ed.loadLayers({ v: 1, background: { zoom: 1, offsetX: 0, offsetY: 0 }, logo: null, texts: [] })
          .then(function () { return ed.setBackground(e.target.result); })
          .catch(function () { error('wl-upload-error', 'Could not open this image.'); });
      } else if (uploadScene) {
        uploadScene.setArt(e.target.result);
      }
      show('wl-upload-preview');
      dropZone.style.display = 'none';
      hide('wl-upload-recover');
      hide('wl-describe-or');
    };
    reader.readAsDataURL(file);
  }

  // KAN-331: "Describe it". Edgar asks Nano Banana for a 600x1200 background
  // (signed request; 20 a day per person). It opens in the editor; if the
  // editor is already open only the background changes, so the customer's
  // text and logo stay where they put them.
  var describeBtn = document.getElementById('wl-describe-btn');
  if (window.WLEditor && describeBtn) show('wl-describe');

  function describeStatus(msg, isError) {
    var st = document.getElementById('wl-describe-status');
    st.textContent = msg;
    st.className = 'wl-describe-status' + (isError ? ' wl-describe-error' : '');
    st.style.display = msg ? '' : 'none';
  }

  function editorOpen() {
    return !!editor && document.getElementById('wl-upload-preview').style.display !== 'none';
  }

  if (describeBtn) describeBtn.addEventListener('click', async function () {
    var prompt = document.getElementById('wl-describe-prompt').value.replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!prompt) { describeStatus('Describe the background you want first.', true); return; }
    if (!client.publicKey) { describeStatus('Please sign in first.', true); return; }
    var idle = describeBtn.textContent;
    describeBtn.disabled = true;
    describeBtn.textContent = 'Creating…';
    describeStatus('Creating your background. This takes about 10 seconds.', false);
    try {
      var signed = await client.sign('DESIGN GENERATE REQUEST', { Timestamp: new Date().toISOString(), Prompt: prompt });
      var fd = new FormData();
      fd.append('text', signed.shareText);
      var resp = await fetch(EDGAR_BASE + '/dao/designs/generate', { method: 'POST', body: fd });
      var body = await resp.json().catch(function () { return {}; });
      if (resp.status === 403) { describeStatus('Finish verifying your email to create backgrounds.', true); return; }
      if (!resp.ok || body.status !== 'ok' || !body.image) {
        describeStatus(body.error || 'Could not create a background. Please try again.', true);
        return;
      }
      if (typeof body.remaining_today === 'number') {
        document.getElementById('wl-describe-count').textContent = body.remaining_today + ' left today';
      }
      var blob = await (await fetch(body.image)).blob();
      var file = new File([blob], 'described-background.png', { type: 'image/png' });
      hide('wl-upload-lowres');
      if (editorOpen()) {
        pendingDesignFile = file;
        await editor.setBackground(body.image);
      } else {
        showPreview(file);
      }
      describeStatus('Done. Drag to position it, then add your logo and text below.', false);
    } catch (e) {
      describeStatus('Network error: ' + e.message, true);
    } finally {
      describeBtn.disabled = false;
      describeBtn.textContent = idle;
    }
  });

  function warnIfLowRes(file) {
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      var low = img.naturalWidth < 300 || img.naturalHeight < 600;
      document.getElementById('wl-upload-lowres').style.display = low ? '' : 'none';
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  async function handleDesignFile(file) {
    var ext = file.name.split('.').pop().toLowerCase();
    if (ext !== 'png' && ext !== 'jpg' && ext !== 'jpeg') {
      error('wl-upload-error', 'Only PNG and JPEG files are supported.');
      return;
    }
    hide('wl-upload-error');
    if (window.WLEditor) {
      // The editor cover-fits any image, so no exact-size gate is needed.
      warnIfLowRes(file);
      showPreview(file);
      return;
    }
    try {
      await validateImageDimensions(file);
      showPreview(file);
    } catch (err) {
      // Never a bare rejection with no way forward: offer the template
      // and an auto-fit that actually produces a conforming file.
      pendingBadFile = file;
      document.getElementById('wl-upload-recover-msg').textContent = String(err);
      show('wl-upload-recover');
    }
  }

  // Scales to cover 600x1200 and center-crops the overflow -- the same
  // "cover" fit CSS object-fit:cover would give you, just baked into a real
  // file so it can be uploaded and reproduced on the actual label.
  function autoFitImageToSpec(file) {
    return new Promise(function(resolve, reject) {
      var reader = new FileReader();
      reader.onload = function(e) {
        var img = document.createElement('img');
        img.onload = function() {
          var canvas = document.createElement('canvas');
          canvas.width = 600;
          canvas.height = 1200;
          var ctx = canvas.getContext('2d');
          var targetRatio = 600 / 1200;
          var srcRatio = img.naturalWidth / img.naturalHeight;
          var sx, sy, sw, sh;
          if (srcRatio > targetRatio) {
            // source is relatively wider -- crop left/right
            sh = img.naturalHeight;
            sw = sh * targetRatio;
            sx = (img.naturalWidth - sw) / 2;
            sy = 0;
          } else {
            // source is relatively taller -- crop top/bottom
            sw = img.naturalWidth;
            sh = sw / targetRatio;
            sx = 0;
            sy = (img.naturalHeight - sh) / 2;
          }
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 600, 1200);
          canvas.toBlob(function(blob) {
            if (!blob) { reject('Could not process image.'); return; }
            resolve(new File([blob], file.name.replace(/\.[^.]+$/, '') + '-autofit.png', { type: 'image/png' }));
          }, 'image/png');
        };
        img.onerror = function() { reject('Cannot read image file.'); };
        img.src = e.target.result;
      };
      reader.onerror = function() { reject('Cannot read image file.'); };
      reader.readAsDataURL(file);
    });
  }

  document.getElementById('wl-upload-autofit').addEventListener('click', async function() {
    if (!pendingBadFile) return;
    try {
      var fitted = await autoFitImageToSpec(pendingBadFile);
      pendingBadFile = null;
      showPreview(fitted);
    } catch (err) {
      document.getElementById('wl-upload-recover-msg').textContent = String(err);
    }
  });

  document.getElementById('wl-upload-recover-cancel').addEventListener('click', function() {
    pendingBadFile = null;
    hide('wl-upload-recover');
  });

  document.getElementById('wl-upload-cancel').addEventListener('click', function() {
    pendingDesignFile = null;
    hide('wl-upload-preview');
    dropZone.style.display = '';
    hide('wl-upload-error');
    show('wl-describe-or');
    describeStatus('', false);
  });

  document.getElementById('wl-upload-submit').addEventListener('click', async function() {
    if (!pendingDesignFile || !client.publicKey) return;
    var btn = document.getElementById('wl-upload-submit');
    hide('wl-upload-error');
    if (editor && !editor.rightsConfirmed()) {
      error('wl-upload-error', 'Please confirm you own or have the right to use the logo.');
      return;
    }
    btn.disabled = true;

    var designId = crypto.randomUUID();
    var filename = pendingDesignFile.name;
    var eh = await emailHash();
    var uploadFile = pendingDesignFile;
    var layersFile = null;
    var folder = 'https://github.com/' + GH_REPO + '/blob/main/designs/' + eh + '/' + designId;
    if (editor) {
      try {
        var flat = await editor.exportPNG();
        filename = filename.replace(/\.[^.]+$/, '') + '.png';
        uploadFile = new File([flat], filename, { type: 'image/png' });
        // Layer data so the design can be re-edited later. Stored next to the
        // PNG as <id>.layers.json (the gallery only reads <id>.json).
        layersFile = new File([JSON.stringify(editor.getLayers())], designId + '.layers.json', { type: 'application/json' });
      } catch (e) {
        error('wl-upload-error', 'Could not prepare your design: ' + e.message);
        btn.disabled = false;
        return;
      }
    }

    var uploadFields = {
      // sign() uses the legacy payload builder (no auto Timestamp — see
      // dao-client/src/payload.ts). Inject it manually: dao.py:369 reads
      // created_at from this field, and loadGallery() below sorts on it.
      // Without it every design's created_at is "" and "newest first" is a
      // no-op (B4). _extract_field() is a plain regex scan for a
      // "- Timestamp: ..." line anywhere in the header, so this doesn't
      // require switching to buildSubmitEvent()/submitEvent() — which
      // can't carry the file attachment this call needs anyway.
      Timestamp: new Date().toISOString(),
      Email: getEmail(),
      'Design ID': designId,
      Filename: filename,
      Dimensions: '2x4in',
      'Destination Design File Location': folder + '.png'
    };
    // Edgar pairs attachment k with the k-th GitHub URL in the text.
    if (layersFile) uploadFields['Layers File Location'] = folder + '.layers.json';
    var signResult = await client.sign('DESIGN UPLOAD EVENT', uploadFields);

    var formData = new FormData();
    formData.append('text', signResult.shareText);
    formData.append('attachment', uploadFile, filename);
    if (layersFile) formData.append('attachment', layersFile, layersFile.name);

    try {
      var resp = await fetch(EDGAR_BASE + '/dao/submit_contribution', { method: 'POST', body: formData });
      var body = await resp.json().catch(function() { return {}; });
      btn.disabled = false;

      // KAN-327: Edgar now drops a design aimed at a folder other than the
      // verified signer's, so a valid signature alone no longer means it was stored.
      if (body.signature_verification === 'success' && body.fileUploadedToGithub === false) {
        error('wl-upload-error', 'Your design could not be saved. Please sign out, sign in again and retry.');
      } else if (body.signature_verification === 'success') {
        pendingDesignFile = null;
        hide('wl-upload-preview');
        dropZone.style.display = '';
        show('wl-describe-or');
        describeStatus('', false);
        document.getElementById('wl-upload-panel').style.display = 'none';
        // B9: the panel used to just close, indistinguishable from a silent
        // failure. Confirm explicitly, then highlight the new card once the
        // grid reloads (designs sort newest-first since B4).
        show('wl-upload-success');
        setTimeout(function() { hide('wl-upload-success'); }, 4000);
        highlightDesignIdOnNextLoad = designId;
        loadGallery();
      } else {
        error('wl-upload-error', body.error || 'Upload failed. Signature verification: ' + body.signature_verification);
      }
    } catch (e) {
      error('wl-upload-error', 'Network error: ' + e.message);
      btn.disabled = false;
    }
  });

  // ─── ORDER ─────────────────────────────────────────────────────────

  function showOrder(design) {
    selectedDesign = design;
    hide('wl-gallery');
    // E1: no marketing frame above the order form. Defensive -- showGallery()
    // already hides it on the only path that reaches showOrder() today, but
    // this state should never depend on that.
    hide('wl-marketing-frame');
    show('wl-order');
    document.getElementById('wl-order-design-img').src = design.image_url;
    if (orderScene) orderScene.setArt(design.image_url);
    document.getElementById('wl-order-design-name').textContent = design.filename || 'Design ' + design.design_id.substring(0, 8);
    updateOrderSummary();
    updateProduceButton();
  }

  document.getElementById('wl-order-back').addEventListener('click', function() {
    hide('wl-order');
    show('wl-gallery');
    selectedDesign = null;
  });

  // B8: realizing the wrong design is selected previously only offered
  // "Back to Gallery" -- an extra click to then find Upload again.
  document.getElementById('wl-order-different-design').addEventListener('click', async function() {
    selectedDesign = null;
    hide('wl-order');
    await showGallery();
    openUploadPanel();
  });

  document.getElementById('wl-order-qty').addEventListener('change', function() {
    updateOrderSummary();
    invalidateShippingRates();
  });

  // E4: there was no summary before -- "Total" (bars only) excluded
  // shipping, so the number on screen was never the number Stripe would
  // actually charge. Reflects the live shipping selection once one exists.
  function updateOrderSummary() {
    var qty = parseInt(document.getElementById('wl-order-qty').value);
    var barsTotal = qty * UNIT_PRICE;
    document.getElementById('wl-order-summary-bars').textContent =
      qty + ' × $' + UNIT_PRICE + ' = ' + barsTotal.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
    document.getElementById('wl-order-summary-trees').textContent =
      '🌳 ' + qty + ' tree' + (qty === 1 ? '' : 's') + ' planted';

    var shippingRow = document.getElementById('wl-order-summary-shipping-row');
    var totalEl = document.getElementById('wl-order-summary-total');
    if (selectedShippingRateAmount != null) {
      shippingRow.style.display = '';
      document.getElementById('wl-order-summary-shipping').textContent =
        selectedShippingRateLabel + ' — ' + selectedShippingRateAmount.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
      var grandTotal = barsTotal + selectedShippingRateAmount;
      totalEl.textContent = 'Total: ' + grandTotal.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
    } else {
      shippingRow.style.display = 'none';
      totalEl.textContent = 'Total: ' + barsTotal.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) + ' + shipping';
    }
  }

  var shippingPolling = null;
  ['wl-ship-address', 'wl-ship-city', 'wl-ship-zip'].forEach(function(id) {
    document.getElementById(id).addEventListener('blur', pollShippingRates);
  });
  document.getElementById('wl-ship-state').addEventListener('change', pollShippingRates);
  var selectedShippingRateId = null;
  var selectedShippingRateAmount = null;
  var selectedShippingRateLabel = null;

  function pollShippingRates() {
    if (shippingPolling) clearTimeout(shippingPolling);
    shippingPolling = setTimeout(calculateShipping, 300);
  }

  // Quantity drives shipping weight (see calculateShipping). A rate quoted
  // before the qty change no longer matches what will actually ship (B3) —
  // clear it immediately so a stale selection can never reach checkout, and
  // re-quote right away if an address is already on file.
  function invalidateShippingRates() {
    selectedShippingRateId = null;
    selectedShippingRateAmount = null;
    selectedShippingRateLabel = null;
    document.getElementById('wl-ship-rates').innerHTML = '';
    updateOrderSummary();
    updateProduceButton();

    var addr = document.getElementById('wl-ship-address').value.trim();
    var city = document.getElementById('wl-ship-city').value.trim();
    var state = document.getElementById('wl-ship-state').value;
    var zip = document.getElementById('wl-ship-zip').value.trim();
    if (addr && city && state && zip) pollShippingRates();
  }

  async function calculateShipping() {
    var addr = document.getElementById('wl-ship-address').value.trim();
    var city = document.getElementById('wl-ship-city').value.trim();
    var state = document.getElementById('wl-ship-state').value;
    var zip = document.getElementById('wl-ship-zip').value.trim();
    if (!addr || !city || !state || !zip) return;

    var qty = parseInt(document.getElementById('wl-order-qty').value);
    var totalWeightOz = (1.76 * qty) + 11.5 + (0.65 * qty);

    try {
      var resp = await fetch(GAS_CHECKOUT + '?' + new URLSearchParams({
        action: 'calculateShippingRates',
        weightOz: totalWeightOz.toFixed(1),
        shippingAddress: JSON.stringify({ address: addr, city: city, state: state, zip: zip, country: 'US' }),
        environment: gasEnvironment()
      }));
      var data = await resp.json().catch(function() { return { status: 'error' }; });
      var ratesDiv = document.getElementById('wl-ship-rates');

      if (data.status === 'success' && data.rates && data.rates.length > 0) {
        ratesDiv.style.display = '';
        ratesDiv.innerHTML = '';
        selectedShippingRateId = null;
        selectedShippingRateAmount = null;
        selectedShippingRateLabel = null;
        for (var i = 0; i < data.rates.length; i++) {
          var rate = data.rates[i];
          var rateAmount = parseFloat(rate.amount);
          var rateLabel = rate.name + ' (' + (rate.deliveryDays || '?') + ')';
          var label = document.createElement('label');
          label.className = 'wl-ship-option';
          var radio = document.createElement('input');
          radio.type = 'radio';
          radio.name = 'wl-ship-rate';
          radio.value = rate.id || ('rate_' + i);
          radio.addEventListener('change', (function(id, amount, lbl) {
            return function() {
              selectedShippingRateId = id;
              selectedShippingRateAmount = amount;
              selectedShippingRateLabel = lbl;
              updateOrderSummary();
              updateProduceButton();
            };
          })(radio.value, rateAmount, rateLabel));
          var span = document.createElement('span');
          span.textContent = rate.name + ' — $' + rateAmount.toFixed(2) + ' (' + (rate.deliveryDays || '?') + ')';
          if (i === 0) radio.checked = true;
          label.appendChild(radio);
          label.appendChild(span);
          ratesDiv.appendChild(label);
          if (i === 0) {
            radio.checked = true;
            selectedShippingRateId = radio.value;
            selectedShippingRateAmount = rateAmount;
            selectedShippingRateLabel = rateLabel;
          }
        }
        updateOrderSummary();
        updateProduceButton();
      } else {
        ratesDiv.style.display = '';
        ratesDiv.innerHTML = '<p class="wl-error">Unable to calculate shipping. Check address and try again.</p>';
        updateProduceButton();
      }
    } catch (e) {
      // B5: this previously failed silently — the button stayed disabled
      // with no indication why, indistinguishable from the page being broken.
      var errDiv = document.getElementById('wl-ship-rates');
      errDiv.style.display = '';
      errDiv.innerHTML = '<p class="wl-error">Could not reach shipping — check your connection and try again.</p>';
      updateProduceButton();
    }
  }

  // B6: a greyed button with no stated reason reads as broken, not as "one
  // more step". Names the blocker instead.
  function updateProduceButton() {
    var hasRate = !!selectedShippingRateId;
    document.getElementById('wl-order-submit').disabled = !hasRate;
    var blocker = document.getElementById('wl-order-blocker');
    if (hasRate) {
      hide('wl-order-blocker');
      return;
    }
    show('wl-order-blocker');
    var addr = document.getElementById('wl-ship-address').value.trim();
    var city = document.getElementById('wl-ship-city').value.trim();
    var state = document.getElementById('wl-ship-state').value;
    var zip = document.getElementById('wl-ship-zip').value.trim();
    blocker.textContent = (addr && city && state && zip)
      ? 'Fetching shipping rates — one moment.'
      : 'Enter a shipping address to see rates and enable checkout.';
  }

  document.getElementById('wl-order-submit').addEventListener('click', async function() {
    if (!selectedDesign || !client.publicKey) return;
    var btn = document.getElementById('wl-order-submit');
    btn.disabled = true;
    hide('wl-order-error');

    var qty = parseInt(document.getElementById('wl-order-qty').value);

    // Record via submit_contribution (GAS handles order processing)
    var result = await client.submitEvent({
      eventType: 'DESIGN ORDER EVENT',
      fields: {
        Email: getEmail(),
        'Design ID': selectedDesign.design_id,
        Quantity: String(qty),
        SKU: 'custom-white-label-chocolate-bar-50g',
        'Unit Price': UNIT_PRICE.toFixed(2)
      }
    });

    if (!result.ok) {
      error('wl-order-error', result.error || 'Order recording failed. Try again.');
      btn.disabled = false;
      return;
    }

    // Build cart for GAS checkout
    var cart = {
      sessionId: 'wl-' + Date.now(),
      items: [{
        productId: 'custom-white-label-chocolate-bar-50g',
        name: 'Custom Chocolate Bar 50g',
        price: UNIT_PRICE,
        quantity: qty,
        weight: 1.76,
        image: selectedDesign.image_url
      }]
    };

    var shippingAddress = {
      address: document.getElementById('wl-ship-address').value.trim(),
      city: document.getElementById('wl-ship-city').value.trim(),
      state: document.getElementById('wl-ship-state').value,
      zip: document.getElementById('wl-ship-zip').value.trim(),
      country: 'US'
    };

    var checkoutParams = new URLSearchParams({
      action: 'createCheckoutSession',
      cart: JSON.stringify(cart),
      shippingAddress: JSON.stringify(shippingAddress),
      selectedShippingRateId: selectedShippingRateId,
      designUrl: selectedDesign.file_url,
      designId: selectedDesign.design_id,
      environment: gasEnvironment()
    });

    try {
      var resp = await fetch(GAS_CHECKOUT + '?' + checkoutParams);
      var data = await resp.json().catch(function() { return { status: 'error' }; });
      if (data.status === 'success' && data.checkoutUrl) {
        // F: Stripe's redirect back only carries ?session_id= -- nothing about
        // what was actually bought. Stash it client-side so the receipt isn't
        // "Session ID: cs_test_..." (developer output, not a receipt).
        var etaDate = new Date();
        etaDate.setDate(etaDate.getDate() + 14);
        localStorage.setItem('agroverse_wl_last_order', JSON.stringify({
          designImageUrl: selectedDesign.image_url,
          designName: selectedDesign.filename || ('Design ' + selectedDesign.design_id.substring(0, 8)),
          qty: qty,
          barsTotal: qty * UNIT_PRICE,
          shippingAmount: selectedShippingRateAmount,
          total: qty * UNIT_PRICE + (selectedShippingRateAmount || 0),
          eta: etaDate.toISOString(),
          email: getEmail()
        }));
        window.location.href = data.checkoutUrl;
      } else {
        error('wl-order-error', data.error || 'Checkout failed.');
        btn.disabled = false;
      }
    } catch (e) {
      error('wl-order-error', 'Network error: ' + e.message);
      btn.disabled = false;
    }
  });

  // ─── SUCCESS ───────────────────────────────────────────────────────

  document.getElementById('wl-success-back').addEventListener('click', function() {
    hide('wl-success');
    showGallery();
  });

  // F: the highest-anxiety moment in the funnel -- "I just wired $2,000 to a
  // chocolate company." A bare Session ID is developer output, not a
  // receipt. Reads the order details stashed client-side right before the
  // Stripe redirect (see the checkout handler above).
  function showSuccess(sessionId) {
    hide('wl-auth');
    hide('wl-gallery');
    hide('wl-order');
    hide('wl-marketing-frame');
    show('wl-success');

    var order = null;
    try { order = JSON.parse(localStorage.getItem('agroverse_wl_last_order') || 'null'); } catch (e) {}

    if (order) {
      var img = document.getElementById('wl-success-design-img');
      img.src = order.designImageUrl;
      img.style.display = '';

      var total = order.total.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
      var etaStr = order.eta ? new Date(order.eta).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
      document.getElementById('wl-success-summary').textContent =
        order.qty + (order.qty === 1 ? ' bar · ' : ' bars · ') + total + (etaStr ? ' · Est. delivery ' + etaStr : '');

      document.getElementById('wl-success-trees').textContent = '🌳 You planted ' + order.qty + (order.qty === 1 ? ' tree.' : ' trees.');

      if (order.email) {
        document.getElementById('wl-success-email').textContent = 'Confirmation sent to ' + order.email;
      }

      // Consumed once -- a page refresh on this same URL shouldn't keep
      // re-showing (and eventually staling) the last order's details.
      localStorage.removeItem('agroverse_wl_last_order');
    }

    document.getElementById('wl-success-ref').textContent = 'Order reference: ' + sessionId;
  }

  // ─── INIT ──────────────────────────────────────────────────────────

  // ONE router. These branches were previously two separate IIFEs, and they
  // raced: the first showed #wl-success, then the second ran initAuth(), which
  // for any returning visitor falls through to showGallery() -> hide('wl-success').
  // Every customer arriving back from Stripe therefore saw "No designs yet"
  // instead of their receipt. Branches are mutually exclusive — keep them that
  // way, and keep the receipt first: it outranks anything else we could render.
  (function init() {
    var params = new URLSearchParams(window.location.search);

    var sessionId = params.get('session_id');
    if (sessionId) {
      showSuccess(sessionId);
      return;
    }

    var em = params.get('em');
    var vk = params.get('vk');
    if (em && vk) {
      verifyFromEmailLink(em, vk);
      return;
    }

    initAuth();
  })();
})();
