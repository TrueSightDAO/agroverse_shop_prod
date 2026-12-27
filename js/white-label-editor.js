/**
 * KAN-328 -- the custom-bar design editor ("studio").
 *
 * A 600x1200 canvas (2"x4" at 300 dpi) with three kinds of layer:
 *   - background: the customer's image, cover-fitted, with zoom + pan;
 *   - logo: one optional uploaded logo, move / scale / opacity, and a required
 *     "I own or have the right to use this logo" confirmation;
 *   - two text lines: font, size, colour, outline, rotation, alignment, position.
 * Touch: two fingers rotate/resize a text line or the logo, or move/zoom the
 * background; one finger on the background scrolls the page.
 * Mouse (and touch too): a round rotate handle sits on the selected text line
 * or logo, and on the background once it is clicked; drag it round the layer's
 * centre to turn it clockwise or counter-clockwise (Gary 2026-12-27).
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
      { text: '', font: 'Playfair Display', size: 72, color: '#ffffff', align: 'center', x: 300, y: 900, rot: 0, stroke: 0, strokeColor: '#3a1f14' },
      { text: '', font: 'Open Sans', size: 44, color: '#ffffff', align: 'center', x: 300, y: 1000, rot: 0, stroke: 0, strokeColor: '#3a1f14' }
    ];
  }

  function mount(container, opts) {
    opts = opts || {};
    var id = 'wl-ed-' + (++uid);
    var state = {
      bg: { img: null, zoom: 1, offsetX: 0, offsetY: 0, rot: 0 },
      logo: null, // {src, img, x, y, scale, opacity, rot}
      texts: defaultTexts()
    };
    var selected = null; // 'logo' | 0 | 1 | null
    var bgActive = false; // background clicked: show its rotate handle
    var drag = null;
    var destroyed = false;

    // ---------- DOM ----------
    var canvas = el('canvas', { className: 'wl-ed-canvas', width: W, height: H, 'aria-label': 'Label design canvas' });
    var ctx = canvas.getContext('2d');
    var touchUi = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    var hint = el('p', { className: 'wl-ed-hint', text: touchUi
      ? 'Drag the bar name, subtitle or logo to move it. Two fingers on it: turn to rotate, pinch to resize. Two fingers on the background: move and zoom the image. Keep everything inside the dashed line.'
      : 'Drag the bar name, subtitle, logo or background to move it. Drag the round handle to rotate it. Keep everything inside the dashed line.' });

    function field(labelText, input) {
      var fid = id + '-' + (++uid);
      input.id = fid;
      return el('div', { className: 'wl-ed-field' }, [el('label', { 'for': fid, text: labelText }), input]);
    }
    function range(min, max, step, value) {
      return el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
    }

    var zoomIn = range(1, 4, 0.01, 1);
    // Touch screens (Gary's UAT): one finger on the background scrolls the
    // page; two fingers move and zoom the image.
    var bgRot = range(-180, 180, 1, 0);
    var bgGroup = el('fieldset', { className: 'wl-ed-group' }, [el('legend', { text: 'Background image' }), field('Zoom', zoomIn), field('Rotation', bgRot)]);

    var logoFile = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/svg+xml' });
    var logoScale = range(0.1, 3, 0.01, 1);
    var logoOpacity = range(0.1, 1, 0.01, 1);
    var logoRot = range(-180, 180, 1, 0);
    var logoRemove = el('button', { type: 'button', className: 'wl-btn wl-btn-outline wl-btn-small', text: 'Remove logo' });
    var rightsBox = el('input', { type: 'checkbox' });
    var rights = el('label', { className: 'wl-ed-rights' }, [rightsBox, document.createTextNode(' I own or have the right to use this logo')]);
    var logoControls = el('div', { className: 'wl-ed-logo-controls' }, [field('Logo size', logoScale), field('Logo rotation', logoRot), field('Logo opacity', logoOpacity), rights, logoRemove]);
    var logoGroup = el('fieldset', { className: 'wl-ed-group' }, [el('legend', { text: 'Logo' }), field('Add a logo (PNG, JPG or SVG)', logoFile), logoControls]);

    var textUi = [0, 1].map(function (i) {
      // Multi-line (Gary's UAT): Enter starts a new line.
      var t = el('textarea', { rows: '2', maxlength: '120', className: 'wl-ed-textarea', placeholder: i === 0 ? 'e.g. Holiday Reserve' : 'e.g. From the Smith family\nChristmas 2026' });
      var font = el('select', {}, FONTS.map(function (f) { return el('option', { value: f, text: f }); }));
      var size = range(24, 160, 1, state.texts[i].size);
      var color = el('input', { type: 'color', value: state.texts[i].color });
      var rot = range(-180, 180, 1, 0);
      var stroke = range(0, 12, 1, 0);
      var strokeColor = el('input', { type: 'color', value: state.texts[i].strokeColor });
      var aligns = ['left', 'center', 'right'].map(function (a) {
        return el('button', { type: 'button', className: 'wl-btn wl-btn-outline wl-ed-align', 'data-align': a, 'aria-pressed': 'false', text: a.charAt(0).toUpperCase() + a.slice(1) });
      });
      var alignRow = el('div', { className: 'wl-ed-align-row', role: 'group', 'aria-label': 'Alignment' }, aligns);
      var group = el('fieldset', { className: 'wl-ed-group' }, [
        el('legend', { text: i === 0 ? 'Bar name' : 'Subtitle' }),
        field(i === 0 ? 'Bar name (big text on the label; Enter for a new line)' : 'Subtitle (smaller text; Enter for a new line)', t),
        field('Font', font), field('Size', size), field('Colour', color),
        field('Outline thickness', stroke), field('Outline colour', strokeColor),
        field('Rotation', rot), alignRow
      ]);
      return { group: group, text: t, font: font, size: size, color: color, rot: rot, stroke: stroke, strokeColor: strokeColor, aligns: aligns };
    });

    var controls = el('div', { className: 'wl-ed-controls' }, [textUi[0].group, textUi[1].group, logoGroup, bgGroup]);
    var stage = el('div', { className: 'wl-ed-stage' }, [canvas, hint]);
    var root = el('div', { className: 'wl-ed' }, [stage, controls]);
    container.appendChild(root);

    // ---------- geometry ----------
    // The background is drawn centred at (W/2 + offsetX, H/2 + offsetY), turned
    // by bg.rot. It must always cover the whole label: the base scale covers the
    // label's bounding box in the image's own axes, and the offset is clamped
    // (in those axes) to the slack that zoom leaves.
    function bgRect() {
      var img = state.bg.img;
      if (!img) return null;
      var a = (state.bg.rot || 0) * RAD, c = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a));
      var needW = W * c + H * sn, needH = W * sn + H * c;
      var base = Math.max(needW / img.naturalWidth, needH / img.naturalHeight);
      var w = img.naturalWidth * base * state.bg.zoom;
      var h = img.naturalHeight * base * state.bg.zoom;
      var ca = Math.cos(a), sa = Math.sin(a);
      // offset into image axes, clamp, back to canvas axes
      var lx = state.bg.offsetX * ca + state.bg.offsetY * sa;
      var ly = -state.bg.offsetX * sa + state.bg.offsetY * ca;
      lx = clamp(lx, -(w - needW) / 2, (w - needW) / 2);
      ly = clamp(ly, -(h - needH) / 2, (h - needH) / 2);
      state.bg.offsetX = lx * ca - ly * sa;
      state.bg.offsetY = lx * sa + ly * ca;
      return { cx: W / 2 + state.bg.offsetX, cy: H / 2 + state.bg.offsetY, w: w, h: h, a: a };
    }

    // Logo and text rects are in each layer's own frame: origin at its anchor
    // (x, y), before its rotation.
    function logoRect() {
      var l = state.logo;
      if (!l || !l.img) return null;
      var w = 300 * l.scale;
      var h = w * (l.img.naturalHeight / l.img.naturalWidth || 1);
      return { x: -w / 2, y: -h / 2, w: w, h: h };
    }
    var RAD = Math.PI / 180;
    function toLocal(p, layer) {
      var a = -(layer.rot || 0) * RAD, dx = p.x - layer.x, dy = p.y - layer.y;
      return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
    }

    function fontCss(t) { return t.size + 'px "' + t.font + '", ' + (FALLBACK[t.font] || 'serif'); }

    function lines(t) { return String(t.text).split('\n'); }
    function lineHeight(t) { return t.size * 1.15; }
    function widest(t) {
      ctx.font = fontCss(t);
      return Math.max.apply(null, lines(t).map(function (l) { return ctx.measureText(l).width; }));
    }

    // (x, y) is the first line's baseline; further lines go below it.
    function textRect(t) {
      if (!t.text) return null;
      var w = widest(t);
      var extra = (lines(t).length - 1) * lineHeight(t);
      var x = t.align === 'left' ? 0 : t.align === 'right' ? -w : -w / 2;
      var pad = t.stroke || 0;
      return { x: x - pad, y: -t.size * 0.85 - pad, w: w + 2 * pad, h: t.size * 1.1 + extra + 2 * pad };
    }

    // ---------- drawing ----------
    function drawLayers(c) {
      c.fillStyle = '#3a1f14';
      c.fillRect(0, 0, W, H);
      var r = bgRect();
      if (r) {
        c.save();
        c.translate(r.cx, r.cy);
        c.rotate(r.a);
        c.drawImage(state.bg.img, -r.w / 2, -r.h / 2, r.w, r.h);
        c.restore();
      }
      var lr = logoRect();
      if (lr) {
        c.save();
        c.translate(state.logo.x, state.logo.y);
        c.rotate((state.logo.rot || 0) * RAD);
        c.globalAlpha = state.logo.opacity;
        c.drawImage(state.logo.img, lr.x, lr.y, lr.w, lr.h);
        c.restore();
      }
      state.texts.forEach(function (t) {
        if (!t.text) return;
        c.save();
        c.translate(t.x, t.y);
        c.rotate((t.rot || 0) * RAD);
        c.font = fontCss(t);
        c.textAlign = t.align;
        c.textBaseline = 'alphabetic';
        c.shadowColor = 'rgba(0,0,0,0.35)';
        c.shadowBlur = 6;
        if (t.stroke > 0) {
          // Outline drawn under the fill, so the letters keep their full shape.
          c.lineJoin = 'round';
          c.lineWidth = t.stroke * 2;
          c.strokeStyle = t.strokeColor;
          lines(t).forEach(function (l, n) { c.strokeText(l, 0, n * lineHeight(t)); });
          c.shadowColor = 'transparent';
        }
        c.fillStyle = t.color;
        lines(t).forEach(function (l, n) { c.fillText(l, 0, n * lineHeight(t)); });
        c.restore();
      });
    }

    function outline(r, layer) {
      if (!r) return;
      ctx.save();
      ctx.translate(layer.x, layer.y);
      ctx.rotate((layer.rot || 0) * RAD);
      ctx.setLineDash([10, 6]);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#f5c542';
      ctx.strokeRect(r.x - 6, r.y - 6, r.w + 12, r.h + 12);
      ctx.restore();
    }

    // ---------- rotate handles ----------
    // A round handle above the selected text line or logo (in its own turned
    // frame), or above the centre of the background once it is clicked.
    // Dragging it sets the rotation to the pointer's angle round the pivot.
    var HANDLE_R = 30;
    var HANDLE_GAP = 46;
    function rotateHandle() {
      var layer = null, r = null;
      if (selected === 'logo') { layer = state.logo; r = logoRect(); }
      else if (selected === 0 || selected === 1) { layer = state.texts[selected]; r = textRect(layer); }
      if (layer && r) {
        var a = (layer.rot || 0) * RAD, ca = Math.cos(a), sa = Math.sin(a);
        var lx = r.x + r.w / 2;
        var at = function (ly) { return { x: layer.x + lx * ca - ly * sa, y: layer.y + lx * sa + ly * ca }; };
        // Above the layer; below it when above would fall off the label.
        var edge = r.y - 6, tip = at(edge - HANDLE_GAP);
        if (tip.x < HANDLE_R || tip.x > W - HANDLE_R || tip.y < HANDLE_R || tip.y > H - HANDLE_R) {
          edge = r.y + r.h + 6;
          tip = at(edge + HANDLE_GAP);
        }
        return { target: selected, pivot: { x: layer.x, y: layer.y }, x: tip.x, y: tip.y, from: at(edge) };
      }
      var b = bgActive && state.bg.img && selected === null ? bgRect() : null;
      if (!b) return null;
      // Keep the handle on the label even when the image centre is panned away.
      var cx = clamp(b.cx, SAFE + 40, W - SAFE - 40), cy = clamp(b.cy, SAFE + 200, H - SAFE - 40);
      var d = Math.min(160, cy - SAFE - HANDLE_R - 4);
      return {
        target: 'bg', pivot: { x: cx, y: cy },
        x: cx + d * Math.sin(b.a), y: cy - d * Math.cos(b.a),
        from: { x: cx, y: cy }
      };
    }
    function onHandle(p) {
      var h = rotateHandle();
      return h && Math.hypot(p.x - h.x, p.y - h.y) <= HANDLE_R + 12 ? h : null;
    }
    function drawHandle() {
      var h = rotateHandle();
      if (!h) return;
      ctx.save();
      ctx.setLineDash([]);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#f5c542';
      ctx.beginPath(); ctx.moveTo(h.from.x, h.from.y); ctx.lineTo(h.x, h.y); ctx.stroke();
      if (h.target === 'bg') { ctx.beginPath(); ctx.arc(h.pivot.x, h.pivot.y, 6, 0, 2 * Math.PI); ctx.fillStyle = '#f5c542'; ctx.fill(); }
      ctx.beginPath(); ctx.arc(h.x, h.y, HANDLE_R, 0, 2 * Math.PI);
      ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = '#f5c542'; ctx.stroke();
      // circular-arrow glyph
      ctx.strokeStyle = '#3a1f14'; ctx.lineWidth = 3; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(h.x, h.y, 14, -0.3 * Math.PI, 1.3 * Math.PI); ctx.stroke();
      var ex = h.x + 14 * Math.cos(-0.3 * Math.PI), ey = h.y + 14 * Math.sin(-0.3 * Math.PI);
      ctx.beginPath(); ctx.moveTo(ex - 9, ey - 3); ctx.lineTo(ex + 1, ey + 2); ctx.lineTo(ex + 2, ey - 10); ctx.stroke();
      ctx.restore();
    }
    function angleAt(p, pivot) { return Math.atan2(p.y - pivot.y, p.x - pivot.x) / RAD; }
    function normRot(rot) {
      rot = ((rot % 360) + 540) % 360 - 180;
      if (Math.abs(rot) < 3) rot = 0; // snap back to straight
      return Math.round(rot);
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
      // On-screen only: show where the bar name and subtitle go until typed.
      state.texts.forEach(function (t, i) {
        if (t.text) return;
        ctx.save();
        ctx.translate(t.x, t.y);
        ctx.rotate((t.rot || 0) * RAD);
        ctx.font = fontCss(t);
        ctx.textAlign = t.align;
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.fillText(i === 0 ? 'Your bar name' : 'Your subtitle', 0, 0);
        ctx.restore();
      });
      if (selected === 'logo') outline(logoRect(), state.logo);
      else if (selected === 0 || selected === 1) outline(textRect(state.texts[selected]), state.texts[selected]);
      drawHandle();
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
    function inside(p, r, layer, pad) {
      if (!r) return false;
      var q = toLocal(p, layer);
      pad = pad || 10;
      return q.x >= r.x - pad && q.x <= r.x + r.w + pad && q.y >= r.y - pad && q.y <= r.y + r.h + pad;
    }

    function hitTest(p, pad) {
      if (inside(p, textRect(state.texts[1]), state.texts[1], pad)) return 1;
      if (inside(p, textRect(state.texts[0]), state.texts[0], pad)) return 0;
      if (state.logo && inside(p, logoRect(), state.logo, pad)) return 'logo';
      return null;
    }

    function onDown(e) {
      var p = toCanvas(e);
      var h = gesture ? null : onHandle(p);
      if (h) {
        var layer = h.target === 'bg' ? state.bg : h.target === 'logo' ? state.logo : state.texts[h.target];
        drag = { id: e.pointerId, rotate: h, startAngle: angleAt(p, h.pivot), rot: layer.rot || 0 };
        if (canvas.setPointerCapture) { try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ } }
        e.preventDefault();
        return;
      }
      selected = hitTest(p);
      bgActive = selected === null && !!state.bg.img;
      if (gesture || (selected === null && e.pointerType === 'touch')) {
        render(); // a finger on the background scrolls the page
        return;
      }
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
      if (!drag && !gesture && e.pointerType === 'mouse') {
        canvas.style.cursor = onHandle(toCanvas(e)) ? 'alias' : '';
      }
      if (gesture || !drag || drag.id !== e.pointerId) return;
      var p = toCanvas(e);
      if (drag.rotate) {
        var h = drag.rotate;
        var rot = normRot(drag.rot + angleAt(p, h.pivot) - drag.startAngle);
        if (h.target === 'bg') state.bg.rot = rot;
        else (h.target === 'logo' ? state.logo : state.texts[h.target]).rot = rot;
        syncControls();
        e.preventDefault();
        changed();
        return;
      }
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
    // ---------- touch gestures (Gary's UAT, 2026-12-26) ----------
    // One finger: on the logo or text it moves it; on the background it
    // scrolls the page. Two fingers: on the logo or text they rotate, resize
    // and move it; on the background they move and zoom the image. The choice
    // is made at touchstart, before the browser starts scrolling.
    var gesture = null;
    function twoFinger(e) {
      var a = toCanvas(e.touches[0]), b = toCanvas(e.touches[1]);
      return { a: a, b: b, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        dist: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), angle: Math.atan2(b.y - a.y, b.x - a.x) };
    }
    function onTouchStart(e) {
      if (e.touches.length === 1) {
        var p1 = toCanvas(e.touches[0]);
        if (hitTest(p1) !== null || onHandle(p1)) e.preventDefault();
        return;
      }
      if (e.touches.length !== 2) return;
      e.preventDefault();
      var g = twoFinger(e);
      // Fingers are usually either side of the text, so test the midpoint and
      // each finger with a generous margin.
      var target = hitTest(g.mid, 40);
      if (target === null) target = hitTest(g.a, 30);
      if (target === null) target = hitTest(g.b, 30);
      var layer = target === 'logo' ? state.logo : target === null ? null : state.texts[target];
      drag = null;
      selected = target;
      bgActive = target === null && !!state.bg.img;
      gesture = { start: g, target: target,
        x: layer ? layer.x : state.bg.offsetX, y: layer ? layer.y : state.bg.offsetY,
        rot: layer ? layer.rot || 0 : state.bg.rot || 0,
        size: target === 'logo' ? layer.scale : layer ? layer.size : state.bg.zoom };
      render();
    }
    function onTouchMove(e) {
      if (!gesture) return;
      e.preventDefault();
      if (e.touches.length < 2) return;
      var g = twoFinger(e), s = gesture.start;
      var k = g.dist / s.dist, dx = g.mid.x - s.mid.x, dy = g.mid.y - s.mid.y;
      var rot = gesture.rot + (g.angle - s.angle) / RAD;
      rot = ((rot + 540) % 360) - 180;
      if (Math.abs(rot) < 3) rot = 0; // snap back to straight
      rot = Math.round(rot);
      if (gesture.target === null) {
        state.bg.zoom = clamp(gesture.size * k, 1, 4);
        state.bg.rot = rot;
        state.bg.offsetX = gesture.x + dx;
        state.bg.offsetY = gesture.y + dy;
      } else {
        var layer = gesture.target === 'logo' ? state.logo : state.texts[gesture.target];
        layer.rot = rot;
        layer.x = clamp(gesture.x + dx, 0, W);
        layer.y = clamp(gesture.y + dy, 0, H);
        if (gesture.target === 'logo') layer.scale = clamp(gesture.size * k, 0.1, 3);
        else layer.size = clamp(Math.round(gesture.size * k), 24, 160);
      }
      syncControls();
      changed();
    }
    function onTouchEnd(e) {
      if (gesture && e.touches.length < 2) {
        gesture = null;
        drag = null; // the finger left behind does not start a drag
        ensureFonts().then(changed);
      }
    }
    canvas.addEventListener('touchstart', onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', onTouchEnd);
    canvas.addEventListener('touchcancel', onTouchEnd);
    // iOS Safari: stop its own pinch-zoom of the page while on the label.
    canvas.addEventListener('gesturestart', function (e) { e.preventDefault(); });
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
      var w = widest(t);
      if (w > maxW) {
        t.size = Math.max(24, Math.floor(t.size * maxW / w));
        textUi[i].size.value = String(t.size);
        if (t.align === 'center') t.x = W / 2;
      }
    }

    // ---------- controls ----------
    function syncControls() {
      zoomIn.value = String(state.bg.zoom);
      bgRot.value = String(state.bg.rot || 0);
      logoControls.style.display = state.logo ? '' : 'none';
      rights.style.display = state.logo ? '' : 'none';
      if (state.logo) {
        logoScale.value = String(state.logo.scale);
        logoOpacity.value = String(state.logo.opacity);
        logoRot.value = String(state.logo.rot || 0);
      }
      textUi.forEach(function (u, i) {
        var t = state.texts[i];
        u.text.value = t.text;
        u.font.value = t.font;
        u.size.value = String(t.size);
        u.color.value = t.color;
        u.rot.value = String(t.rot || 0);
        u.stroke.value = String(t.stroke || 0);
        u.strokeColor.value = t.strokeColor;
        u.aligns.forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-align') === t.align ? 'true' : 'false'); });
      });
    }

    bgRot.addEventListener('input', function () { state.bg.rot = clamp(parseInt(bgRot.value, 10) || 0, -180, 180); changed(); });
    zoomIn.addEventListener('input', function () { state.bg.zoom = clamp(parseFloat(zoomIn.value) || 1, 1, 4); changed(); });
    logoFile.addEventListener('change', function () {
      if (logoFile.files && logoFile.files[0]) api.addLogo(logoFile.files[0]);
    });
    logoScale.addEventListener('input', function () { if (state.logo) { state.logo.scale = clamp(parseFloat(logoScale.value), 0.1, 3); changed(); } });
    logoRot.addEventListener('input', function () { if (state.logo) { state.logo.rot = clamp(parseInt(logoRot.value, 10) || 0, -180, 180); changed(); } });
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
      u.rot.addEventListener('input', function () { t[i].rot = clamp(parseInt(u.rot.value, 10) || 0, -180, 180); selected = i; changed(); });
      u.stroke.addEventListener('input', function () { t[i].stroke = clamp(parseInt(u.stroke.value, 10) || 0, 0, 12); changed(); });
      u.strokeColor.addEventListener('input', function () { t[i].strokeColor = u.strokeColor.value; if (!t[i].stroke) { t[i].stroke = 3; u.stroke.value = '3'; } changed(); });
      u.aligns.forEach(function (b) {
        b.addEventListener('click', function () { t[i].align = b.getAttribute('data-align'); syncControls(); changed(); });
      });
    });

    // ---------- API ----------
    var api = {
      setBackground: function (src) {
        return loadImage(src).then(function (img) {
          state.bg.img = img;
          state.bg.zoom = 1; state.bg.offsetX = 0; state.bg.offsetY = 0; state.bg.rot = 0;
          syncControls(); changed();
        });
      },
      addLogo: function (file) {
        return readFile(file).then(function (src) {
          return loadImage(src).then(function (img) {
            state.logo = { src: src, img: img, x: 300, y: 300, scale: 1, opacity: 1, rot: 0 };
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
          background: { zoom: state.bg.zoom, offsetX: state.bg.offsetX, offsetY: state.bg.offsetY, rot: state.bg.rot || 0 },
          logo: state.logo ? { src: state.logo.src, x: state.logo.x, y: state.logo.y, scale: state.logo.scale, opacity: state.logo.opacity, rot: state.logo.rot || 0 } : null,
          texts: state.texts.map(function (t) {
            return { text: t.text, font: t.font, size: t.size, color: t.color, align: t.align, x: t.x, y: t.y,
              rot: t.rot || 0, stroke: t.stroke || 0, strokeColor: t.strokeColor };
          })
        };
      },
      loadLayers: function (json) {
        if (!json || json.v !== 1) return Promise.reject(new Error('Unsupported layer data'));
        var b = json.background || {};
        state.bg.zoom = clamp(+b.zoom || 1, 1, 4);
        state.bg.offsetX = +b.offsetX || 0;
        state.bg.offsetY = +b.offsetY || 0;
        state.bg.rot = clamp(+b.rot || 0, -180, 180);
        var d = defaultTexts();
        state.texts = [0, 1].map(function (i) {
          var t = (json.texts || [])[i] || {};
          return {
            text: String(t.text || '').slice(0, 120),
            font: FONTS.indexOf(t.font) >= 0 ? t.font : d[i].font,
            size: clamp(+t.size || d[i].size, 24, 160),
            color: /^#[0-9a-fA-F]{6}$/.test(t.color || '') ? t.color : d[i].color,
            align: ['left', 'center', 'right'].indexOf(t.align) >= 0 ? t.align : 'center',
            x: clamp(isFinite(+t.x) ? +t.x : d[i].x, 0, W),
            y: clamp(isFinite(+t.y) ? +t.y : d[i].y, 0, H),
            rot: clamp(+t.rot || 0, -180, 180),
            stroke: clamp(+t.stroke || 0, 0, 12),
            strokeColor: /^#[0-9a-fA-F]{6}$/.test(t.strokeColor || '') ? t.strokeColor : d[i].strokeColor
          };
        });
        var l = json.logo;
        var p = l && typeof l.src === 'string' && l.src.indexOf('data:image/') === 0
          ? loadImage(l.src).then(function (img) {
              state.logo = { src: l.src, img: img, x: clamp(+l.x || 300, 0, W), y: clamp(+l.y || 300, 0, H),
                scale: clamp(+l.scale || 1, 0.1, 3), opacity: clamp(+l.opacity || 1, 0.1, 1), rot: clamp(+l.rot || 0, -180, 180) };
            })
          : Promise.resolve(state.logo = null);
        return p.then(ensureFonts).then(function () { selected = null; syncControls(); changed(); });
      },
      clearBackground: function () { state.bg.img = null; state.bg.zoom = 1; state.bg.offsetX = 0; state.bg.offsetY = 0; state.bg.rot = 0; syncControls(); changed(); },
      hasBackground: function () { return !!state.bg.img; },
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
