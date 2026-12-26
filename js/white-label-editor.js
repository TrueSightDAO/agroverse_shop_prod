/**
 * KAN-328 -- the custom-bar design editor ("studio").
 *
 * A 600x1200 canvas (2"x4" at 300 dpi) with three kinds of layer:
 *   - background: the customer's image, cover-fitted, with zoom + pan;
 *   - logo: one optional uploaded logo, move / scale / opacity, and a required
 *     "I own or have the right to use this logo" confirmation;
 *   - two text lines: font, size, colour, alignment, position.
 * Text and logo are drawn by the browser (never by an AI), so they stay sharp
 * in print and can be edited again later from getLayers() JSON.
 *
 * exportPNG() flattens to exactly 600x1200 with no guides or selection marks.
 * The dashed safe-area guide (1/8" = 38px inset) is on-screen only.
 *
 *   var ed = WLEditor.mount(el, { onChange: fn });
 *   ed.setBackground(src) / ed.addLogo(file) / ed.exportPNG() / ed.getLayers()
 *   ed.loadLayers(json) / ed.rightsConfirmed() / ed.destroy()
 */
(function () {
  'use strict';

  var W = 600;
  var H = 1200;
  var SAFE = 38; // 1/8" at 300 dpi
  var FONTS = ['Playfair Display', 'Open Sans', 'Georgia', 'Arial'];
  var FALLBACK = { 'Playfair Display': 'serif', 'Open Sans': 'sans-serif', 'Georgia': 'serif', 'Arial': 'sans-serif' };

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      if (/^https?:/i.test(src)) img.crossOrigin = 'anonymous';
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('Could not load image')); };
      img.src = src;
    });
  }

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(new Error('Could not read file')); };
      r.readAsDataURL(file);
    });
  }

  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'className') n.className = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }

  var uid = 0;

  function defaultTexts() {
    return [
      { text: '', font: 'Playfair Display', size: 72, color: '#ffffff', align: 'center', x: 300, y: 900 },
      { text: '', font: 'Open Sans', size: 44, color: '#ffffff', align: 'center', x: 300, y: 1000 }
    ];
  }

  function mount(container, opts) {
    opts = opts || {};
    var id = 'wl-ed-' + (++uid);
    var state = {
      bg: { img: null, zoom: 1, offsetX: 0, offsetY: 0 },
      logo: null, // {src, img, x, y, scale, opacity}
      texts: defaultTexts()
    };
    var selected = null; // 'logo' | 0 | 1 | null
    var drag = null;
    var destroyed = false;

    // ---------- DOM ----------
    var canvas = el('canvas', { className: 'wl-ed-canvas', width: W, height: H, 'aria-label': 'Label design canvas' });
    var ctx = canvas.getContext('2d');
    var hint = el('p', { className: 'wl-ed-hint', text: 'Keep text inside the dashed line. Drag the image, logo or text to move it.' });

    function field(labelText, input) {
      var fid = id + '-' + (++uid);
      input.id = fid;
      return el('div', { className: 'wl-ed-field' }, [el('label', { 'for': fid, text: labelText }), input]);
    }
    function range(min, max, step, value) {
      return el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
    }

    var zoomIn = range(1, 4, 0.01, 1);
    var bgGroup = el('fieldset', { className: 'wl-ed-group' }, [el('legend', { text: 'Background' }), field('Zoom', zoomIn)]);

    var logoFile = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/svg+xml' });
    var logoScale = range(0.1, 3, 0.01, 1);
    var logoOpacity = range(0.1, 1, 0.01, 1);
    var logoRemove = el('button', { type: 'button', className: 'wl-btn wl-btn-outline wl-btn-small', text: 'Remove logo' });
    var rightsBox = el('input', { type: 'checkbox' });
    var rights = el('label', { className: 'wl-ed-rights' }, [rightsBox, document.createTextNode(' I own or have the right to use this logo')]);
    var logoControls = el('div', { className: 'wl-ed-logo-controls' }, [field('Logo size', logoScale), field('Logo opacity', logoOpacity), rights, logoRemove]);
    var logoGroup = el('fieldset', { className: 'wl-ed-group' }, [el('legend', { text: 'Logo' }), field('Add a logo (PNG, JPG or SVG)', logoFile), logoControls]);

    var textUi = [0, 1].map(function (i) {
      var t = el('input', { type: 'text', maxlength: '60', placeholder: i === 0 ? 'e.g. Happy Holidays' : 'e.g. from the Smith family' });
      var font = el('select', {}, FONTS.map(function (f) { return el('option', { value: f, text: f }); }));
      var size = range(24, 160, 1, state.texts[i].size);
      var color = el('input', { type: 'color', value: state.texts[i].color });
      var aligns = ['left', 'center', 'right'].map(function (a) {
        return el('button', { type: 'button', className: 'wl-btn wl-btn-outline wl-ed-align', 'data-align': a, 'aria-pressed': 'false', text: a.charAt(0).toUpperCase() + a.slice(1) });
      });
      var alignRow = el('div', { className: 'wl-ed-align-row', role: 'group', 'aria-label': 'Alignment' }, aligns);
      var group = el('fieldset', { className: 'wl-ed-group' }, [
        el('legend', { text: 'Line ' + (i + 1) }),
        field('Text', t), field('Font', font), field('Size', size), field('Colour', color), alignRow
      ]);
      return { group: group, text: t, font: font, size: size, color: color, aligns: aligns };
    });

    var controls = el('div', { className: 'wl-ed-controls' }, [bgGroup, logoGroup, textUi[0].group, textUi[1].group]);
    var stage = el('div', { className: 'wl-ed-stage' }, [canvas, hint]);
    var root = el('div', { className: 'wl-ed' }, [stage, controls]);
    container.appendChild(root);

    // ---------- geometry ----------
    function bgRect() {
      var img = state.bg.img;
      if (!img) return null;
      var base = Math.max(W / img.naturalWidth, H / img.naturalHeight);
      var w = img.naturalWidth * base * state.bg.zoom;
      var h = img.naturalHeight * base * state.bg.zoom;
      var maxX = (w - W) / 2;
      var maxY = (h - H) / 2;
      state.bg.offsetX = clamp(state.bg.offsetX, -maxX, maxX);
      state.bg.offsetY = clamp(state.bg.offsetY, -maxY, maxY);
      return { x: (W - w) / 2 + state.bg.offsetX, y: (H - h) / 2 + state.bg.offsetY, w: w, h: h };
    }

    function logoRect() {
      var l = state.logo;
      if (!l || !l.img) return null;
      var w = 300 * l.scale;
      var h = w * (l.img.naturalHeight / l.img.naturalWidth || 1);
      return { x: l.x - w / 2, y: l.y - h / 2, w: w, h: h };
    }

    function fontCss(t) { return t.size + 'px "' + t.font + '", ' + (FALLBACK[t.font] || 'serif'); }

    function textRect(t) {
      if (!t.text) return null;
      ctx.font = fontCss(t);
      var w = ctx.measureText(t.text).width;
      var x = t.align === 'left' ? t.x : t.align === 'right' ? t.x - w : t.x - w / 2;
      return { x: x, y: t.y - t.size * 0.85, w: w, h: t.size * 1.1 };
    }

    // ---------- drawing ----------
    function drawLayers(c) {
      c.fillStyle = '#3a1f14';
      c.fillRect(0, 0, W, H);
      var r = bgRect();
      if (r) c.drawImage(state.bg.img, r.x, r.y, r.w, r.h);
      var lr = logoRect();
      if (lr) {
        c.save();
        c.globalAlpha = state.logo.opacity;
        c.drawImage(state.logo.img, lr.x, lr.y, lr.w, lr.h);
        c.restore();
      }
      state.texts.forEach(function (t) {
        if (!t.text) return;
        c.save();
        c.font = fontCss(t);
        c.fillStyle = t.color;
        c.textAlign = t.align;
        c.textBaseline = 'alphabetic';
        c.shadowColor = 'rgba(0,0,0,0.35)';
        c.shadowBlur = 6;
        c.fillText(t.text, t.x, t.y);
        c.restore();
      });
    }

    function outline(r) {
      if (!r) return;
      ctx.save();
      ctx.setLineDash([10, 6]);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#f5c542';
      ctx.strokeRect(r.x - 6, r.y - 6, r.w + 12, r.h + 12);
      ctx.restore();
    }

    function render() {
      if (destroyed) return;
      drawLayers(ctx);
      ctx.save();
      ctx.setLineDash([12, 8]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.strokeRect(SAFE, SAFE, W - 2 * SAFE, H - 2 * SAFE);
      ctx.restore();
      if (selected === 'logo') outline(logoRect());
      else if (selected === 0 || selected === 1) outline(textRect(state.texts[selected]));
    }

    function changed() {
      render();
      if (opts.onChange) opts.onChange();
    }

    function ensureFonts() {
      if (!document.fonts || !document.fonts.load) return Promise.resolve();
      return Promise.all(state.texts.map(function (t) {
        return document.fonts.load(t.size + 'px "' + t.font + '"').catch(function () {});
      }));
    }

    // ---------- pointer ----------
    function toCanvas(e) {
      var rect = canvas.getBoundingClientRect();
      return { x: (e.clientX - rect.left) * (W / rect.width), y: (e.clientY - rect.top) * (H / rect.height) };
    }
    function inside(p, r) { return r && p.x >= r.x - 10 && p.x <= r.x + r.w + 10 && p.y >= r.y - 10 && p.y <= r.y + r.h + 10; }

    function hitTest(p) {
      if (inside(p, textRect(state.texts[1]))) return 1;
      if (inside(p, textRect(state.texts[0]))) return 0;
      if (inside(p, logoRect())) return 'logo';
      return null;
    }

    function onDown(e) {
      var p = toCanvas(e);
      selected = hitTest(p);
      var target = selected === 'logo' ? state.logo : (selected === null ? state.bg : state.texts[selected]);
      drag = {
        id: e.pointerId, start: p,
        ox: selected === null ? state.bg.offsetX : target.x,
        oy: selected === null ? state.bg.offsetY : target.y
      };
      if (canvas.setPointerCapture) { try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ } }
      e.preventDefault();
      render();
    }
    function onMove(e) {
      if (!drag || drag.id !== e.pointerId) return;
      var p = toCanvas(e);
      var dx = p.x - drag.start.x;
      var dy = p.y - drag.start.y;
      if (selected === null) {
        state.bg.offsetX = drag.ox + dx;
        state.bg.offsetY = drag.oy + dy;
      } else {
        var t = selected === 'logo' ? state.logo : state.texts[selected];
        t.x = clamp(drag.ox + dx, 0, W);
        t.y = clamp(drag.oy + dy, 0, H);
      }
      e.preventDefault();
      changed();
    }
    function onUp(e) {
      if (drag && drag.id === e.pointerId) drag = null;
    }
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);

    // While typing, shrink a line that would run past the safe area (never
    // below 24px), and recentre it horizontally if it was centred.
    function fitText(i) {
      var t = state.texts[i];
      if (!t.text) return;
      var maxW = W - 2 * SAFE - 8;
      ctx.font = fontCss(t);
      var w = ctx.measureText(t.text).width;
      if (w > maxW) {
        t.size = Math.max(24, Math.floor(t.size * maxW / w));
        textUi[i].size.value = String(t.size);
        if (t.align === 'center') t.x = W / 2;
      }
    }

    // ---------- controls ----------
    function syncControls() {
      zoomIn.value = String(state.bg.zoom);
      logoControls.style.display = state.logo ? '' : 'none';
      rights.style.display = state.logo ? '' : 'none';
      if (state.logo) {
        logoScale.value = String(state.logo.scale);
        logoOpacity.value = String(state.logo.opacity);
      }
      textUi.forEach(function (u, i) {
        var t = state.texts[i];
        u.text.value = t.text;
        u.font.value = t.font;
        u.size.value = String(t.size);
        u.color.value = t.color;
        u.aligns.forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-align') === t.align ? 'true' : 'false'); });
      });
    }

    zoomIn.addEventListener('input', function () { state.bg.zoom = clamp(parseFloat(zoomIn.value) || 1, 1, 4); changed(); });
    logoFile.addEventListener('change', function () {
      if (logoFile.files && logoFile.files[0]) api.addLogo(logoFile.files[0]);
    });
    logoScale.addEventListener('input', function () { if (state.logo) { state.logo.scale = clamp(parseFloat(logoScale.value), 0.1, 3); changed(); } });
    logoOpacity.addEventListener('input', function () { if (state.logo) { state.logo.opacity = clamp(parseFloat(logoOpacity.value), 0.1, 1); changed(); } });
    logoRemove.addEventListener('click', function () {
      state.logo = null; rightsBox.checked = false; logoFile.value = '';
      if (selected === 'logo') selected = null;
      syncControls(); changed();
    });
    rightsBox.addEventListener('change', function () { if (opts.onChange) opts.onChange(); });

    textUi.forEach(function (u, i) {
      // Read state.texts on every event: loadLayers() replaces the array.
      var t = { get 0() { return state.texts[0]; }, get 1() { return state.texts[1]; } };
      u.text.addEventListener('input', function () { t[i].text = u.text.value; selected = i; fitText(i); changed(); });
      u.font.addEventListener('change', function () { t[i].font = u.font.value; ensureFonts().then(changed); });
      u.size.addEventListener('input', function () { t[i].size = clamp(parseInt(u.size.value, 10) || 24, 24, 160); ensureFonts().then(changed); });
      u.color.addEventListener('input', function () { t[i].color = u.color.value; changed(); });
      u.aligns.forEach(function (b) {
        b.addEventListener('click', function () { t[i].align = b.getAttribute('data-align'); syncControls(); changed(); });
      });
    });

    // ---------- API ----------
    var api = {
      setBackground: function (src) {
        return loadImage(src).then(function (img) {
          state.bg.img = img;
          state.bg.zoom = 1; state.bg.offsetX = 0; state.bg.offsetY = 0;
          syncControls(); changed();
        });
      },
      addLogo: function (file) {
        return readFile(file).then(function (src) {
          return loadImage(src).then(function (img) {
            state.logo = { src: src, img: img, x: 300, y: 300, scale: 1, opacity: 1 };
            rightsBox.checked = false;
            selected = 'logo';
            syncControls(); changed();
          });
        });
      },
      exportPNG: function () {
        return ensureFonts().then(function () {
          var out = document.createElement('canvas');
          out.width = W; out.height = H;
          drawLayers(out.getContext('2d'));
          return new Promise(function (resolve, reject) {
            out.toBlob(function (b) { b ? resolve(b) : reject(new Error('Export failed')); }, 'image/png');
          });
        });
      },
      getLayers: function () {
        return {
          v: 1,
          background: { zoom: state.bg.zoom, offsetX: state.bg.offsetX, offsetY: state.bg.offsetY },
          logo: state.logo ? { src: state.logo.src, x: state.logo.x, y: state.logo.y, scale: state.logo.scale, opacity: state.logo.opacity } : null,
          texts: state.texts.map(function (t) { return { text: t.text, font: t.font, size: t.size, color: t.color, align: t.align, x: t.x, y: t.y }; })
        };
      },
      loadLayers: function (json) {
        if (!json || json.v !== 1) return Promise.reject(new Error('Unsupported layer data'));
        var b = json.background || {};
        state.bg.zoom = clamp(+b.zoom || 1, 1, 4);
        state.bg.offsetX = +b.offsetX || 0;
        state.bg.offsetY = +b.offsetY || 0;
        var d = defaultTexts();
        state.texts = [0, 1].map(function (i) {
          var t = (json.texts || [])[i] || {};
          return {
            text: String(t.text || ''),
            font: FONTS.indexOf(t.font) >= 0 ? t.font : d[i].font,
            size: clamp(+t.size || d[i].size, 24, 160),
            color: /^#[0-9a-fA-F]{6}$/.test(t.color || '') ? t.color : d[i].color,
            align: ['left', 'center', 'right'].indexOf(t.align) >= 0 ? t.align : 'center',
            x: clamp(isFinite(+t.x) ? +t.x : d[i].x, 0, W),
            y: clamp(isFinite(+t.y) ? +t.y : d[i].y, 0, H)
          };
        });
        var l = json.logo;
        var p = l && typeof l.src === 'string' && l.src.indexOf('data:image/') === 0
          ? loadImage(l.src).then(function (img) {
              state.logo = { src: l.src, img: img, x: clamp(+l.x || 300, 0, W), y: clamp(+l.y || 300, 0, H),
                scale: clamp(+l.scale || 1, 0.1, 3), opacity: clamp(+l.opacity || 1, 0.1, 1) };
            })
          : Promise.resolve(state.logo = null);
        return p.then(ensureFonts).then(function () { selected = null; syncControls(); changed(); });
      },
      rightsConfirmed: function () { return !state.logo || rightsBox.checked; },
      destroy: function () {
        destroyed = true;
        if (root.parentNode) root.parentNode.removeChild(root);
      }
    };

    syncControls();
    ensureFonts().then(render);
    return api;
  }

  window.WLEditor = { mount: mount, WIDTH: W, HEIGHT: H, SAFE_INSET: SAFE };
})();
