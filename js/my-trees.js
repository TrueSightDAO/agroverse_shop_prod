/**
 * My Trees (KAN-237)
 *
 * Identity comes from the **"Verify this browser"** process (GLOSSARY.md):
 * this browser holds an RSA keypair, and Edgar confirms that key belongs to a
 * verified email. Terms used here:
 *   - "Verify this browser"  = the one-time linking action
 *   - "verified browser"     = Edgar reports the key ACTIVE
 *
 * Flow:
 *   0. WEBVIEW GUARD — runs FIRST, before any keypair can be minted. An in-app
 *      browser (Gmail / Instagram) has isolated or ephemeral storage, so a key
 *      created there can never complete verification. Blocking early means we
 *      never orphan a key in a sandbox that can never finish the handshake.
 *   1. VERIFICATION RETURN — ?em=&vk= means we are back from the emailed link:
 *      submit the signed EMAIL VERIFICATION EVENT, then poll Edgar until ACTIVE.
 *   2. VERIFIED BROWSER — Edgar says ACTIVE: load trees for the email EDGAR
 *      reports. That address is never taken from a text box or from
 *      localStorage on this path.
 *   3. NOT VERIFIED — offer "Verify this browser": email -> verification link
 *      -> "check your email". No trees until the handshake completes.
 *   4. POST that email to Edgar's /dao/my-trees-hash -> {token, cache_path}
 *   5. GET lineage-assets/trees/<token>.json  (public, peppered blind index)
 *   6. Render the tree cards.
 *
 * Relinking is normal, not a bug. Cleared site data, a new device, and iOS
 * Safari storage eviction all legitimately destroy the keypair; because the
 * private key never leaves the browser the fix is always to re-link, never to
 * "recover". Safe to repeat because Edgar allows multiple ACTIVE keys per email.
 */
(function () {
  'use strict';

  var EDGAR_BASE = 'https://edgar.truesight.me';
  var TREES_CACHE_BASE =
    'https://raw.githubusercontent.com/TrueSightDAO/lineage-assets/main/';
  var VERIFY_PAGE = 'https://agroverse.shop/verify_request.html';

  // Remembered address, used ONLY to prefill the form and label the device bar.
  // Never used as the authority for a lookup -- Edgar's answer always wins.
  var EMAIL_KEY = 'agroverse_my_trees_email';

  // dao-client stores `${prefix}public_key` (default prefix `truesight_dao_`)
  // AND the bare legacy pair, and migrates between them on load. Probe all
  // three so a browser verified via the DApp is still recognised here.
  var KEYPAIR_CANDIDATES = [
    ['truesight_dao_public_key', 'truesight_dao_private_key'],
    ['dao_public_key', 'dao_private_key'],
    ['publicKey', 'privateKey']
  ];

  var form = document.getElementById('my-trees-form');
  var input = document.getElementById('my-trees-email');
  var submitBtn = document.getElementById('my-trees-submit');
  var results = document.getElementById('my-trees-results');
  var deviceBar = document.getElementById('my-trees-device');
  var deviceEmail = document.getElementById('my-trees-device-email');
  var switchBtn = document.getElementById('my-trees-switch');

  if (!form || !input || !results) return;

  // ---- in-app webview guard ----------------------------------------------
  //
  // MUST be evaluated BEFORE any keypair generation. Mirrors js/white-label.js
  // (not exposed globally): Android webviews end with "; wv"; iOS in-app
  // webviews (Gmail, Instagram) send an ordinary Safari UA with the standalone
  // browser tokens absent, so absence -- not presence -- identifies them.
  function isInAppWebView() {
    var ua = navigator.userAgent || '';
    if (/;\s*wv\b/i.test(ua)) return true; // Android WebView
    if (/FBAN|FBAV|Instagram|Line\/|Twitter/i.test(ua)) return true;
    if (!/iPhone|iPad|iPod/i.test(ua)) return false;
    return !(/Safari\//i.test(ua) || /CriOS\//i.test(ua));
  }

  // ---- dao-client --------------------------------------------------------
  //
  // Option names are edgarBase / verifyUrl / storagePrefix / publicKeyKey /
  // privateKeyKey. Passing `baseUrl` is silently IGNORED (falls back to the
  // default host), so the constructor call below is deliberate.
  function getClient() {
    var Ctor = typeof window.DaoClient === 'function' ? window.DaoClient : null;
    if (!Ctor) return null;
    if (getClient._inst) return getClient._inst;
    try {
      getClient._inst = new Ctor({
        edgarBase: EDGAR_BASE,
        verifyUrl: VERIFY_PAGE
      });
    } catch (err) {
      return null;
    }
    return getClient._inst;
  }

  // ---- local keypair presence (never mints) ------------------------------

  function currentKeypair() {
    for (var i = 0; i < KEYPAIR_CANDIDATES.length; i++) {
      try {
        var pub = localStorage.getItem(KEYPAIR_CANDIDATES[i][0]);
        var priv = localStorage.getItem(KEYPAIR_CANDIDATES[i][1]);
        if (pub && priv) return { publicKey: pub, privateKey: priv };
      } catch (err) {
        /* storage blocked -- treat as no keypair */
      }
    }
    return null;
  }

  function hasKeypair() {
    return !!currentKeypair();
  }

  function clearKeypair() {
    for (var i = 0; i < KEYPAIR_CANDIDATES.length; i++) {
      try {
        localStorage.removeItem(KEYPAIR_CANDIDATES[i][0]);
        localStorage.removeItem(KEYPAIR_CANDIDATES[i][1]);
      } catch (err) {
        /* non-fatal */
      }
    }
  }

  function getEmail() {
    try {
      return localStorage.getItem(EMAIL_KEY) || '';
    } catch (err) {
      return '';
    }
  }

  function setEmail(email) {
    try {
      localStorage.setItem(EMAIL_KEY, email);
    } catch (err) {
      /* non-fatal */
    }
  }

  function clearEmail() {
    try {
      localStorage.removeItem(EMAIL_KEY);
      localStorage.removeItem(MAP_TREES_KEY);
    } catch (err) {
      /* non-fatal */
    }
  }

  // The shared map (/map/) colours the signed-in person's trees differently.
  // It reads only QR ids from here: no email, no names.
  var MAP_TREES_KEY = 'agroverse_map_my_trees';

  function rememberMapTrees(mine, guarding) {
    try {
      localStorage.setItem(MAP_TREES_KEY, JSON.stringify({ mine: mine, guarding: guarding }));
    } catch (err) {
      /* non-fatal */
    }
  }

  // ---- Edgar status ------------------------------------------------------
  //
  // encodeURIComponent is NOT optional: an RSA SPKI public key is ~392 base64
  // chars and usually contains '+', which a query string decodes to a SPACE
  // server-side. An unencoded key matches no row and answers {"status":"NONE"}
  // forever -- a silent wrong answer with no error to catch (proven live
  // against edgar.truesight.me, pinned by the white-label signin tests).
  //
  // Read-only: never mints a key, never POSTs.
  async function fetchStatus(publicKey) {
    if (!publicKey) return { status: 'NO_KEY' };
    var url =
      EDGAR_BASE +
      '/dao/email_registration_status?public_key=' +
      encodeURIComponent(publicKey);
    try {
      var resp = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' }
      });
      var body = await resp.json().catch(function () {
        return {};
      });
      if (!resp.ok) {
        return { status: 'ERROR', error: body.error || 'HTTP ' + resp.status };
      }
      return {
        status: (body.status || 'NONE').toUpperCase(),
        email: body.email || '',
        resendAvailableInS: body.resend_available_in_s || 0
      };
    } catch (err) {
      return { status: 'ERROR', error: 'network' };
    }
  }

  // ---- email events ------------------------------------------------------
  //
  // dao-client@1.1.0-rc.4's parseEmailRegistration() reads body.email_registration
  // (snake_case) while Edgar returns emailRegistration (camelCase), so it is
  // ALWAYS undefined and every consumer of registerEmail()/verifyEmail() --
  // including oracle -- never sees ACTIVE. Worked around here exactly as
  // js/white-label.js does: client.sign() (the one public method that signs
  // without parsing/consuming the response) plus our own raw JSON read.
  // Timestamp is injected manually because client.sign() uses the legacy
  // non-Timestamp payload builder, and Edgar needs it.
  function parseEmailRegistration(body) {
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
    return { status: status, email: er.email, error: er.error };
  }

  async function submitEmailEvent(eventName, fields) {
    var client = getClient();
    if (!client) return { ok: false, error: 'client_unavailable' };
    try {
      var signed = await client.sign(
        eventName,
        Object.assign({ Timestamp: new Date().toISOString() }, fields)
      );
      var formData = new FormData();
      formData.append('text', signed.shareText);
      var resp = await fetch(EDGAR_BASE + '/dao/submit_contribution', {
        method: 'POST',
        body: formData
      });
      var body = await resp.json().catch(function () {
        return {};
      });
      var er = parseEmailRegistration(body);
      return {
        ok: body.signature_verification === 'success',
        error: (er && er.error) || body.error,
        emailRegistration: er
      };
    } catch (err) {
      return { ok: false, error: 'network' };
    }
  }

  function registerEmail(email) {
    return submitEmailEvent('EMAIL REGISTERED EVENT', { Email: email });
  }

  function verifyEmail(email, vk) {
    return submitEmailEvent('EMAIL VERIFICATION EVENT', {
      Email: email,
      'Verification Key': vk
    });
  }

  // ---- rendering ---------------------------------------------------------

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function setState(html) {
    results.innerHTML = html;
  }

  function loadingState(message) {
    setState(
      '<div class="state-box" role="status">' +
        '<div class="spinner"></div>' +
        '<h2>' + escapeHtml(message || 'Loading your trees\u2026') + '</h2>' +
        '</div>'
    );
  }

  function emptyState(email) {
    setState(
      '<div class="state-box">' +
        '<h2>No trees linked to this email yet</h2>' +
        '<p>We could not find any sponsored trees for <strong>' +
        escapeHtml(email) + '</strong>.</p>' +
        '<p style="margin-top:10px">If you used a different address at checkout, ' +
        'verify that one instead.</p>' +
        '<div class="state-actions">' +
          '<button class="link-btn" id="my-trees-try-other" type="button">Use a different email</button>' +
        '</div>' +
        '</div>'
    );
    wireById('my-trees-try-other', unlink);
  }

  function errorState(message) {
    setState(
      '<div class="state-box is-error" role="alert">' +
        '<h2>Something went wrong</h2>' +
        '<p>' + escapeHtml(message) + '</p>' +
        '</div>'
    );
  }

  function unavailableState() {
    setState(
      '<div class="state-box is-error" role="alert">' +
        '<h2>Lookup is temporarily unavailable</h2>' +
        '<p>We are still setting this up. Please try again later.</p>' +
        '</div>'
    );
  }

  function webviewState() {
    setState(
      '<div class="state-box is-error" role="alert">' +
        '<h2>Open this page in Safari or Chrome</h2>' +
        '<p>You are viewing this inside an in-app browser, which keeps its own ' +
        'isolated storage. Verify this browser from Safari or Chrome instead \u2014 ' +
        'we deliberately do not start an identity here, because a key created in ' +
        'an in-app browser can never finish verification.</p>' +
        '<div class="state-actions">' +
          '<button class="link-btn" id="my-trees-copy-url" type="button">Copy page address</button>' +
        '</div>' +
        '</div>'
    );
    wireById('my-trees-copy-url', function () {
      var btn = document.getElementById('my-trees-copy-url');
      var url = window.location.origin + '/my-trees/';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () {
          if (btn) btn.textContent = 'Copied \u2014 paste into Safari or Chrome';
        }, function () {});
      }
    });
  }

  function pendingState(email) {
    setState(
      '<div class="state-box" role="status">' +
        '<h2>Check your email</h2>' +
        '<p>We sent a verification link to <strong>' + escapeHtml(email) + '</strong>.</p>' +
        '<p style="margin-top:10px">Open it on <strong>this device and this ' +
        'browser</strong> \u2014 the link finishes the handshake in the browser that ' +
        'started it. Your trees load automatically once it completes.</p>' +
        '<div class="state-actions">' +
          '<button class="link-btn" id="my-trees-recheck" type="button">I have verified \u2014 check again</button>' +
        '</div>' +
        '</div>'
    );
    wireById('my-trees-recheck', function () {
      var btn = document.getElementById('my-trees-recheck');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Checking\u2026';
      }
      boot();
    });
  }

  function linkIntroState(message) {
    if (message) {
      setState(
        '<div class="state-box is-error" role="alert">' +
          '<h2>Verification did not complete</h2>' +
          '<p>' + escapeHtml(message) + '</p>' +
          '<p style="margin-top:10px">Enter your email below to start a fresh verification.</p>' +
          '</div>'
      );
    } else {
      setState(
        '<div class="state-box">' +
          '<h2>Verify this browser</h2>' +
          '<p>Enter the email you used at checkout. We will email you a link to ' +
          'confirm this is your browser \u2014 then your sponsored trees appear here ' +
          'automatically, every visit.</p>' +
          '</div>'
      );
    }
  }

  function wireById(id, handler) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('click', handler);
  }

  function factRow(label, value) {
    if (!value) return '';
    return '<li><strong>' + escapeHtml(label) + ':</strong> ' + escapeHtml(value) + '</li>';
  }

  function treeCard(tree, opts) {
    var readOnly = !!(opts && opts.readOnly);
    var qrId = tree.qr_id || '';
    // Where the TREE was planted (planting_farm/region) is usually not where
    // the bag's cacao was grown (farm/state). Show the planting site as the
    // tree's place and the cacao origin as a separate fact; fall back to the
    // old cacao-origin display only when no planting site is known.
    var plantingFarm = tree.planting_farm || '';
    var cacaoOrigin = [tree.farm, tree.state].filter(Boolean).join(', ');
    var farm = plantingFarm || tree.farm || '';
    var location = plantingFarm
      ? [tree.planting_region, 'Brazil'].filter(Boolean).join(', ')
      : [tree.state, tree.country].filter(Boolean).join(', ');

    var photo = tree.seedling_photo_url
      ? '<img class="tree-card-photo" loading="lazy" alt="Seedling for tree ' +
        escapeHtml(qrId) + '" src="' + escapeHtml(tree.seedling_photo_url) + '"/>'
      : '<div class="tree-card-photo-placeholder">No photo yet</div>';

    var guardian = tree.guardian_name
      ? '<div class="tree-guardian">Guardian: <strong>' +
        escapeHtml(tree.guardian_name) + '</strong></div>'
      : '';

    var actions = [];
    if (tree.scan_target) {
      actions.push('<a href="' + escapeHtml(tree.scan_target) + '">View provenance</a>');
    }
    if (tree.linked_tree && qrId) {
      actions.push(
        '<a class="secondary tree-map-link" href="/map/?tree=' + encodeURIComponent(qrId) +
        '">See it on the map</a>'
      );
    }
    if (tree.certificate_url) {
      actions.push(
        '<a class="secondary tree-cert-link" href="' + escapeHtml(tree.certificate_url) +
        '" rel="noopener" target="_blank">\u2b07\ufe0f Certificate (PDF)</a>'
      );
    }
    if (tree.planting_video_url) {
      actions.push(
        '<a class="secondary" href="' + escapeHtml(tree.planting_video_url) +
        '" rel="noopener" target="_blank">Planting video</a>'
      );
    }

    return (
      '<article class="tree-card" data-qr-id="' + escapeHtml(qrId) + '">' + photo +
        '<div class="tree-card-body">' +
          '<h3>' + escapeHtml(farm || 'Tree ' + qrId) + '</h3>' +
          (location ? '<div class="tree-location">' + escapeHtml(location) + '</div>' : '') +
          '<ul class="tree-facts">' +
            (plantingFarm ? factRow('Cacao from', cacaoOrigin) : '') +
            factRow('Tree ID', qrId) +
            factRow('Status', tree.status) +
            factRow('Planted', tree.planted_at) +
            factRow('Minted', tree.minted_at) +
          '</ul>' +
          guardian +
          // Gary 2026-12-24: the name goes on the tree's certificate, so once
          // it is set it is final here; only unnamed trees get the editor.
          (tree.guardian_name ? guardianLockedNote() : readOnly ? '' : guardianEditor(qrId, '')) +
          '<div class="tree-actions">' + actions.join('') + '</div>' +
        '</div>' +
      '</article>'
    );
  }

  // ---- certificate download ------------------------------------------------
  //
  // Certificates are published as lineage-assets/certs/<qr_id>__cert.pdf and
  // the tree data carries no pointer to them (publishing IS the reference --
  // SUNMINT_CERTIFICATE_ISSUE_SOP section 2). Probe each card the same way the
  // truesight.me/qr provenance page does, and add the link only when the file
  // exists, so a tree without a certificate never shows a dead link.

  var CERT_BASE = TREES_CACHE_BASE + 'certs/';

  function attachCertificateLinks() {
    var cards = document.querySelectorAll('.tree-card[data-qr-id]');
    Array.prototype.forEach.call(cards, function (card) {
      var qrId = card.getAttribute('data-qr-id') || '';
      if (!/^[A-Za-z0-9_\-]+$/.test(qrId)) return;
      if (card.querySelector('.tree-cert-link')) return;
      var url = CERT_BASE + encodeURIComponent(qrId) + '__cert.pdf';
      fetch(url, { method: 'HEAD', cache: 'no-store' })
        .then(function (r) {
          if (!r.ok || card.querySelector('.tree-cert-link')) return;
          var actions = card.querySelector('.tree-actions');
          if (!actions) return;
          var a = document.createElement('a');
          a.className = 'secondary tree-cert-link';
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener';
          a.textContent = '\u2b07\ufe0f Certificate (PDF)';
          actions.appendChild(a);
        })
        .catch(function () { /* no certificate link -- non-fatal */ });
    });
  }

  // ---- awaiting a tree (KAN-276, design Stage 1) --------------------------
  //
  // A SOLD QR code that was never linked to a tree is NOT a tree -- it must
  // never be rendered as one (build_trees_index.py keeps it out of trees[] for
  // exactly that reason). It still belongs to its buyer, so it appears here
  // instead, as a separate card that offers the naming control. Naming is what
  // triggers the tree match, so this card is the way out of the deadlock: the
  // buyer could not be asked to name a tree that was never linked.
  //
  // No ownership check is repeated here. The save goes through the same
  // guardianEditor()/wireGuardianEditors() path as a linked tree, and Edgar
  // re-checks col L against the signer's email on the way in.

  function pendingCard(item) {
    var qrId = item.qr_id || '';
    var location = [item.state, item.country].filter(Boolean).join(', ');

    return (
      '<article class="tree-card is-pending">' +
        '<div class="tree-card-body">' +
          '<h3>' + escapeHtml(item.farm || 'Your cacao purchase') + '</h3>' +
          (location ? '<div class="tree-location">' + escapeHtml(location) + '</div>' : '') +
          '<ul class="tree-facts">' +
            factRow('QR code', qrId) +
            factRow('Status', item.status) +
            factRow('Purchased', item.purchased_at) +
          '</ul>' +
          '<p class="pending-blurb">Give this tree a guardian name and we\u2019ll ' +
            'match it to a newly planted cacao tree next to your others.</p>' +
          guardianEditor(qrId, '') +
          (item.scan_target
            ? '<div class="tree-actions">' +
                '<a class="secondary" href="' + escapeHtml(item.scan_target) +
                '" rel="noopener" target="_blank">View provenance</a>' +
              '</div>'
            : '') +
        '</div>' +
      '</article>'
    );
  }

  function pendingSection(pending) {
    if (!pending.length) return '';
    return (
      '<section class="pending-section">' +
        '<h2 class="pending-heading">Name a guardian \ud83c\udf31</h2>' +
        '<p class="pending-intro">Each of these purchases plants a cacao tree. ' +
          'Name its guardian and we\u2019ll link it to a newly planted tree for you.</p>' +
        '<div class="trees-grid">' + pending.map(pendingCard).join('') + '</div>' +
      '</section>'
    );
  }

  // ---- trees you are guardian of (KAN-299) ---------------------------------
  //
  // Edgar matches the verified address against Tree Guardian Email (col AJ)
  // server-side and returns only QR ids; the guardian email itself is never
  // published (KAN-251). Each card is built from the public qrs/<id>.json
  // manifest, projected onto the same fields the owner cache uses. These cards
  // are read-only: naming a tree stays with its owner.

  function guardianTreeFromManifest(m) {
    var lineage = (m && m.lineage) || {};
    return {
      qr_id: m.qr_id || '',
      status: m.status || '',
      minted_at: m.minted_at || '',
      scan_target: m.scan_target || '',
      planted_at: lineage.planted_at || '',
      seedling_photo_url: lineage.seedling_photo_url || '',
      planting_video_url: lineage.planting_video_url || '',
      certificate_url: lineage.certificate_url || '',
      guardian_name: m.tree_guardian_name || '',
      farm: lineage.farm || '',
      state: lineage.state || '',
      country: lineage.country || '',
      planting_farm: (lineage.planting_site || {}).farm || '',
      planting_region: (lineage.planting_site || {}).region || '',
      linked_tree: lineage.linked_tree || ''
    };
  }

  async function fetchGuardianTrees(qrIds) {
    var ids = (qrIds || []).filter(function (id) {
      return /^[A-Za-z0-9_\-]+$/.test(id);
    });
    var results = await Promise.all(ids.map(function (id) {
      return fetch(TREES_CACHE_BASE + 'qrs/' + encodeURIComponent(id) + '.json', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (m) { return m ? guardianTreeFromManifest(m) : null; })
        .catch(function () { return null; });
    }));
    return results.filter(Boolean);
  }

  function guardianSection(guardianTrees) {
    if (!guardianTrees.length) return '';
    var n = guardianTrees.length;
    return (
      '<section class="guardian-section">' +
        '<h2 class="guardian-heading">Trees you\u2019re guardian of \ud83c\udf33</h2>' +
        '<p class="guardian-intro">' +
          (n === 1 ? 'This tree was' : 'These ' + n + ' trees were') +
          ' named for you by the person who sponsored ' + (n === 1 ? 'it' : 'them') + '.</p>' +
        '<div class="trees-grid">' +
          guardianTrees.map(function (t) { return treeCard(t, { readOnly: true }); }).join('') +
        '</div>' +
      '</section>'
    );
  }

  function renderTrees(payload, email, guardianTrees) {
    var trees = Array.isArray(payload && payload.trees) ? payload.trees : [];
    var pending = Array.isArray(payload && payload.pending) ? payload.pending : [];
    var owned = {};
    trees.forEach(function (t) { owned[t.qr_id] = true; });
    // A tree you sponsored AND are guardian of already shows above, editable.
    var guarded = (guardianTrees || []).filter(function (t) { return !owned[t.qr_id]; });
    rememberMapTrees(Object.keys(owned), guarded.map(function (t) { return t.qr_id; }));

    // Came from the map's "Find my trees"? Go back once there is a planted
    // tree to show there.
    var planted = trees.concat(guarded).some(function (t) { return t.linked_tree; });
    if (takeReturnToMap() && planted) {
      window.location.replace('/map/?mine=1');
      return;
    }

    // Only genuinely empty when there is nothing in EITHER list. A buyer whose
    // purchases are all awaiting a tree has real holdings -- showing "No trees
    // linked to this email yet" to them is the bug this section exists to fix.
    if (!trees.length && !pending.length && !guarded.length) {
      emptyState(email);
      return;
    }

    var parts = [];
    if (trees.length) {
      var count = trees.length;
      parts.push(
        '<p class="trees-summary">' + count +
          (count === 1 ? ' tree sponsored' : ' trees sponsored') + '</p>'
      );
      parts.push('<div class="trees-grid">' + trees.map(treeCard).join('') + '</div>');
    }
    if (pending.length) {
      parts.push(pendingSection(pending));
    }
    if (guarded.length) {
      parts.push(guardianSection(guarded));
    }

    setState(parts.join(''));
    wireGuardianEditors();
    attachCertificateLinks();
  }

  // ---- view switching ----------------------------------------------------

  function showForm(prefill) {
    if (deviceBar) deviceBar.hidden = true;
    if (deviceEmail) deviceEmail.textContent = '';
    form.hidden = false;
    if (typeof prefill === 'string' && prefill) input.value = prefill;
    try {
      input.focus();
    } catch (err) {
      /* ignore */
    }
  }

  function showLinked(email) {
    form.hidden = true;
    if (deviceBar) {
      deviceBar.hidden = false;
      if (deviceEmail) deviceEmail.textContent = email;
    }
  }

  // Switching identity on a shared device needs a new keypair, so the old one
  // is discarded deliberately and the user re-verifies. That is the documented
  // behaviour: re-link, never "recover".
  function unlink() {
    clearKeypair();
    clearEmail();
    showForm('');
    linkIntroState('');
  }


  // ---- naming a tree (KAN-239) -------------------------------------------
  //
  // Consumer-facing: the visitor is a buyer, not a governor. No override
  // field, no DAO vocabulary. Identity is the browser's own keypair -- Edgar
  // reads the address out of the signed payload and compares it to the
  // tree's owner, so this page never takes the visitor's word for who they are.

  var TAG_RE = /\[[A-Za-z][A-Za-z ]*EVENT\]/i;

  function setGuardianMsg(el, text, kind) {
    if (!el) return;
    el.textContent = text || '';
    el.className = 'guardian-msg' + (kind ? ' is-' + kind : '');
  }

  function guardianErrorMessage(status, body) {
    if (status === 403) return "This tree isn't linked to your email yet.";
    if (status === 401) return 'We could not verify this browser. Try "Verify this browser" again.';
    if (body && typeof body.error === 'string' && !TAG_RE.test(body.error)) return body.error;
    return 'We could not save the name just now. Please try again.';
  }

  function guardianLockedNote() {
    return '<p class="guardian-locked">This name is on the tree\u2019s certificate, so it can\u2019t be changed. ' +
      'Spotted a mistake? Email <a href="mailto:community@agroverse.shop">community@agroverse.shop</a>.</p>';
  }

  function guardianEditor(qrId, currentName) {
    var id = 'g-name-' + qrId;
    return (
      '<div class="tree-guardian-edit" data-qr="' + escapeHtml(qrId) + '">' +
        '<button type="button" class="link-btn guardian-edit-toggle">' +
          (currentName ? 'Change the name' : 'Name this tree') +
        '</button>' +
        '<div class="guardian-form" hidden>' +
          '<label for="' + escapeHtml(id) + '">Who is this tree for?</label>' +
          '<input id="' + escapeHtml(id) + '" class="guardian-name" type="text" ' +
            'maxlength="80" autocomplete="off" ' +
            'placeholder="A name, or a dedication" ' +
            'value="' + escapeHtml(currentName || '') + '">' +
          '<button type="button" class="guardian-save">Save name</button>' +
          '<div class="guardian-msg" role="status" aria-live="polite"></div>' +
        '</div>' +
      '</div>'
    );
  }

  async function saveGuardianName(qrId, rawName, msgEl, btn) {
    var name = (rawName || '').trim();
    if (!name) return setGuardianMsg(msgEl, 'Please enter a name first.', 'error');
    if (TAG_RE.test(name)) {
      return setGuardianMsg(msgEl, 'Please remove the square-bracket tag from the name.', 'error');
    }
    var client = getClient();
    if (!client) return setGuardianMsg(msgEl, 'Saving is not available in this browser.', 'error');

    var label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving\u2026';
    setGuardianMsg(msgEl, '', '');

    try {
      var signed = await client.sign('QR CODE UPDATE EVENT', {
        'QR Code': qrId,
        'Tree Guardian Name': name,
        Timestamp: new Date().toISOString()
      });
      var fd = new FormData();
      fd.append('text', signed.shareText);
      var res = await fetch(EDGAR_BASE + '/dao/submit_contribution', { method: 'POST', body: fd });
      var body = await res.json().catch(function () { return {}; });
      btn.disabled = false;
      btn.textContent = label;
      if (!body || body.signature_verification !== 'success') {
        return setGuardianMsg(msgEl, guardianErrorMessage(res.status, body), 'error');
      }
      // Deliberately NOT re-rendering from the cache: Edgar regenerates it
      // asynchronously, so an immediate re-read would show the OLD name and
      // look like the save failed. The next visit reflects it.
      setGuardianMsg(msgEl, 'Saved \u2014 this tree is now named \u201c' + name + '\u201d.', 'ok');
      // The name is final once saved: lock the form so it can't be saved again.
      var host = btn.closest('.tree-guardian-edit');
      if (host) {
        var toggle = host.querySelector('.guardian-edit-toggle');
        if (toggle) toggle.remove();
        var inp = host.querySelector('.guardian-name');
        if (inp) { inp.readOnly = true; inp.disabled = true; }
        btn.remove();
        host.insertAdjacentHTML('beforeend', guardianLockedNote());
      }
    } catch (err) {
      btn.disabled = false;
      btn.textContent = label;
      setGuardianMsg(msgEl, 'Could not reach the server. Please try again.', 'error');
    }
  }

  function wireGuardianEditors() {
    if (!results || results._guardianWired) return;
    results._guardianWired = true;
    results.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;

      var toggle = t.closest('.guardian-edit-toggle');
      if (toggle) {
        var box = toggle.closest('.tree-guardian-edit');
        var f = box && box.querySelector('.guardian-form');
        if (f) {
          f.hidden = !f.hidden;
          if (!f.hidden) {
            var inp = f.querySelector('.guardian-name');
            if (inp) inp.focus();
          }
        }
        return;
      }

      var save = t.closest('.guardian-save');
      if (save) {
        var host = save.closest('.tree-guardian-edit');
        if (!host) return;
        saveGuardianName(
          host.getAttribute('data-qr'),
          host.querySelector('.guardian-name').value,
          host.querySelector('.guardian-msg'),
          save
        );
      }
    });
  }

  // ---- signed lookup -----------------------------------------------------

  async function fetchTreesHash(email) {
    var client = getClient();
    if (!client) return { ok: false, error: 'client_unavailable' };
    try {
      var signed = await client.sign('MY TREES LOOKUP EVENT', {
        Email: email,
        Timestamp: new Date().toISOString()
      });
      var fd = new FormData();
      fd.append('text', signed.shareText);
      // Sent alongside the signature purely so this page keeps working against
      // an Edgar that predates the signed-lookup change: the old route reads
      // this field, the new route ignores it and trusts only the signature.
      // Makes the two deploys order-independent instead of a hard cutover.
      fd.append('email', email);
      var res = await fetch(EDGAR_BASE + '/dao/my-trees-hash', { method: 'POST', body: fd });
      if (res.status === 503) return { ok: false, status: 503 };
      var body = await res.json().catch(function () { return {}; });
      if (!res.ok) return { ok: false, status: res.status, error: body && body.error };
      return {
        ok: true,
        token: body.token,
        cachePath: body.cache_path,
        // Absent on an Edgar that predates KAN-299 -- treated as none.
        guardianQrs: Array.isArray(body.guardian_qrs) ? body.guardian_qrs : []
      };
    } catch (err) {
      return { ok: false, error: 'network' };
    }
  }

  function lookupErrorMessage(result) {
    if (result.status === 401) {
      return 'We could not verify this browser. Try "Verify this browser" again.';
    }
    if (result.status === 403) {
      return 'That email is not verified yet. Use the exact address from your receipt \u2014 dots and +tags count.';
    }
    if (result.error === 'network') {
      return 'Could not reach the server. Please check your connection and try again.';
    }
    return 'We could not complete the lookup (error ' + (result.status || 'unknown') + ').';
  }
  // ---- lookup ------------------------------------------------------------

  async function lookup(email) {
    loadingState();

    // 1. email -> blind-index token (Edgar)
    var token, cachePath, guardianQrs = [];
    try {
      // SIGNED, not a bare {"email"}: Edgar reads the address out of the
      // signed payload and ignores the claim, so a stranger cannot ask for
      // someone else's trees.
      var hashRes = await fetchTreesHash(email);
      if (!hashRes.ok) {
        if (hashRes.status === 503) {
          unavailableState();
          return;
        }
        errorState(lookupErrorMessage(hashRes));
        return;
      }
      token = hashRes.token;
      cachePath = hashRes.cachePath;
      guardianQrs = hashRes.guardianQrs || [];
      if (!token) {
        errorState('The lookup returned an unexpected response.');
        return;
      }
    } catch (err) {
      errorState('Could not reach the server. Please check your connection and try again.');
      return;
    }

    // 2. token -> public tree cache file
    var url = TREES_CACHE_BASE + (cachePath || 'trees/' + token + '.json');
    try {
      var guardianPromise = fetchGuardianTrees(guardianQrs);
      var res2 = await fetch(url, { cache: 'no-store' });
      var payload = null;
      // 404 = this address sponsored nothing. That is no longer "empty" on its
      // own: the same person may still be guardian of trees others sponsored.
      if (res2.status !== 404) {
        if (!res2.ok) {
          errorState('We could not load your trees (error ' + res2.status + ').');
          return;
        }
        payload = await res2.json();
      }
      renderTrees(payload, email, await guardianPromise);
    } catch (err) {
      errorState('Could not load your tree records. Please try again.');
    }
  }

  // ---- verification handshake -------------------------------------------

  // Edgar's activation lags the submit reply, so one check right after the
  // click can still read VERIFYING. Poll briefly before giving up.
  async function pollUntilActive(attempts, delayMs) {
    for (var i = 0; i < attempts; i++) {
      var kp = currentKeypair();
      var st = await fetchStatus(kp && kp.publicKey);
      if (st.status === 'ACTIVE') return st;
      if (st.status === 'NONE' || st.status === 'ERROR') {
        // Nothing to wait for; the key is not recognised at all.
        return st;
      }
      if (i < attempts - 1) {
        await new Promise(function (resolve) {
          setTimeout(resolve, delayMs);
        });
      }
    }
    return { status: 'VERIFYING' };
  }

  // "Find my trees" on /map/ links here with ?then=map. Remember it across the
  // email-verification round trip (which drops the query), for an hour.
  var RETURN_KEY = 'agroverse_my_trees_then';

  function noteReturnToMap() {
    if (param('then') !== 'map') return;
    try {
      localStorage.setItem(RETURN_KEY, String(Date.now()));
    } catch (err) {
      /* non-fatal */
    }
  }

  function takeReturnToMap() {
    try {
      var at = Number(localStorage.getItem(RETURN_KEY) || 0);
      localStorage.removeItem(RETURN_KEY);
      return at > 0 && Date.now() - at < 3600 * 1000;
    } catch (err) {
      return false;
    }
  }

  function param(name) {
    try {
      return new URLSearchParams(window.location.search).get(name) || '';
    } catch (err) {
      return '';
    }
  }

  function stripQuery() {
    try {
      if (window.history && window.history.replaceState) {
        window.history.replaceState(
          {},
          document.title,
          window.location.pathname + window.location.hash
        );
      }
    } catch (err) {
      /* non-fatal */
    }
  }

  async function handleVerificationReturn(em, vk) {
    if (!hasKeypair()) {
      // The link opened in a browser that does not hold the keypair. Because
      // localStorage is origin-scoped this cannot be rescued here.
      showForm('');
      linkIntroState(
        'This link is for a different browser. Open the verification email on ' +
        'the device and browser where you started, or enter your email below to ' +
        'start again here.'
      );
      stripQuery();
      return;
    }

    showForm('');
    loadingState('Verifying this browser\u2026');

    var result = await verifyEmail(em, vk);
    var er = result && result.emailRegistration;
    var status = (er && er.status) || '';

    // A re-clicked or retried link comes back already_consumed / activated.
    // That is SUCCESS, not an error -- never strand the user on a used link.
    var accepted =
      status === 'activated' ||
      status === 'already_consumed' ||
      status === 'pending_verification' ||
      (result && result.ok);

    var st = await pollUntilActive(accepted ? 6 : 2, 1500);
    stripQuery();

    if (st.status === 'ACTIVE') {
      var email = st.email || em;
      setEmail(email);
      showLinked(email);
      await lookup(email);
      return;
    }

    if (accepted) {
      showForm('');
      setEmail(em);
      pendingState(em);
      return;
    }

    showForm(em);
    linkIntroState(
      'The verification link was not accepted. It may have expired \u2014 enter your ' +
      'email below to send a fresh one.'
    );
  }

  // ---- boot --------------------------------------------------------------

  async function boot() {
    noteReturnToMap();
    // 0. Block in-app webviews BEFORE any keypair can exist.
    if (isInAppWebView()) {
      if (form) form.hidden = true;
      if (deviceBar) deviceBar.hidden = true;
      webviewState();
      return;
    }

    // 1. Returning from the emailed link?
    var em = param('em');
    var vk = param('vk');
    if (em && vk) {
      await handleVerificationReturn(em, vk);
      return;
    }

    // 2. Verified browser? Ask Edgar, not localStorage.
    var kp = currentKeypair();
    if (kp) {
      loadingState('Checking this browser\u2026');
      var st = await fetchStatus(kp.publicKey);

      if (st.status === 'ACTIVE') {
        var email = st.email || getEmail();
        if (email) {
          setEmail(email);
          showLinked(email);
          await lookup(email);
          return;
        }
        showForm('');
        linkIntroState('');
        return;
      }

      if (st.status === 'VERIFYING') {
        var known = st.email || getEmail();
        if (known) setEmail(known);
        showForm(known);
        pendingState(known || 'your email address');
        return;
      }

      // NONE / NO_KEY / ERROR: the key is not recognised. Re-link, never
      // attempt to "recover" -- the private key never left this browser.
      showForm(getEmail());
      linkIntroState('');
      return;
    }

    // 3. No keypair at all -- first visit, cleared storage, or iOS eviction.
    if (getEmail()) clearEmail();
    showForm('');
    linkIntroState('');
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();

    var email = (input.value || '').trim();
    if (!email || email.indexOf('@') === -1) {
      errorState('Please enter a valid email address.');
      input.focus();
      return;
    }

    var client = getClient();
    if (!client) {
      errorState('Could not load the verification library. Please check your connection and reload.');
      return;
    }

    submitBtn.disabled = true;

    // THIS is the only place a keypair may be minted -- explicit user action,
    // after the webview guard has already passed.
    Promise.resolve()
      .then(function () {
        return client.ensureKeys();
      })
      .then(function () {
        return registerEmail(email);
      })
      .then(function () {
        setEmail(email);
        pendingState(email);
      })
      .catch(function () {
        errorState('We could not send the verification email. Please try again.');
      })
      .finally(function () {
        submitBtn.disabled = false;
      });
  });

  if (switchBtn) switchBtn.addEventListener('click', unlink);

  boot();
})();
