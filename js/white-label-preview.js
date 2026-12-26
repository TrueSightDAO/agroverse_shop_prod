/*
 * KAN-334 -- "On the bar": the customer's REAL label art shown on our 81% dark
 * chocolate bar.
 *
 * The scene is our own product photo (81-dark-chocolate-bar-50g-packaging.jpg,
 * cropped to the bar's envelope). Nothing outside the 2"x4" label is generated
 * or altered (Gary 2026-12-26): the customer's PNG simply replaces the printed
 * label, in the label box measured from the photo's pixels.
 */
(function (root) {
  'use strict';

  var BASE = '/assets/images/products/preview-scenes/';
  // label = [x0, y0, x1, y1] in the scene's pixels. The envelope is cut out of
  // 81-dark-chocolate-bar-50g-packaging.jpg unchanged (label measured there at
  // 1189..1454 x 220..743, widened a few px so no old-label edge shows) and laid
  // flat, centred, on chocolate velvet with soft folds and sheen (generated in
  // code, no AI). The photo is a top-down shot, so a flat lay is what fits.
  var SCENES = [
    { id: 'dark-bar', name: '81% dark chocolate bar', src: 'dark-bar.jpg', width: 700, height: 1000, label: [214, 236, 486, 765] }
  ];
  var cache = {};

  function load(src) {
    if (cache[src]) return cache[src];
    cache[src] = new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { delete cache[src]; reject(new Error('image failed: ' + src)); };
      img.src = src;
    });
    return cache[src];
  }

  // The label box the art fills. Exposed for tests.
  function artBox(label) {
    return { x: label[0], y: label[1], w: label[2] - label[0], h: label[3] - label[1] };
  }

  function byId(id) {
    for (var i = 0; i < SCENES.length; i++) if (SCENES[i].id === id) return SCENES[i];
    return SCENES[0];
  }

  /* Render scene `sceneId` with `artSrc` (URL or data: URL) into `canvas`. */
  function render(canvas, sceneId, artSrc) {
    var scene = byId(sceneId);
    canvas.width = scene.width;
    canvas.height = scene.height;
    return Promise.all([load(BASE + scene.src), load(artSrc)]).then(function (imgs) {
      var ctx = canvas.getContext('2d');
      var box = artBox(scene.label);
      ctx.drawImage(imgs[0], 0, 0, scene.width, scene.height);
      ctx.drawImage(imgs[1], box.x, box.y, box.w, box.h);
      return canvas;
    });
  }

  /*
   * Mount a preview into `container`. Returns { setArt(src), setScene(id) }.
   * Scene chips appear only when there is more than one scene.
   */
  function mount(container, opts) {
    opts = opts || {};
    container.innerHTML = '';
    container.classList.add('wl-scene');
    var canvas = document.createElement('canvas');
    canvas.className = 'wl-scene-canvas';
    canvas.setAttribute('role', 'img');
    var note = document.createElement('p');
    note.className = 'wl-scene-note';
    note.textContent = 'Your label, exactly as printed, on our 81% dark chocolate bar.';
    var chips = null;
    var state = { scene: byId(opts.scene).id, art: null };
    container.appendChild(canvas);
    if (SCENES.length > 1) {
      chips = document.createElement('div');
      chips.className = 'wl-scene-chips';
      chips.setAttribute('role', 'radiogroup');
      chips.setAttribute('aria-label', 'Preview scene');
      SCENES.forEach(function (s) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'wl-scene-chip';
        b.textContent = s.name;
        b.setAttribute('role', 'radio');
        b.dataset.scene = s.id;
        b.addEventListener('click', function () { api.setScene(s.id); });
        chips.appendChild(b);
      });
      container.appendChild(chips);
    }
    container.appendChild(note);

    function paint() {
      if (chips) {
        Array.prototype.forEach.call(chips.children, function (b) {
          var on = b.dataset.scene === state.scene;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      }
      canvas.setAttribute('aria-label', 'Your design on the ' + byId(state.scene).name);
      if (!state.art) return Promise.resolve();
      return render(canvas, state.scene, state.art).catch(function () {
        container.classList.add('wl-scene-failed'); // the flat image stays visible
      });
    }
    var api = {
      setArt: function (src) { state.art = src; container.classList.remove('wl-scene-failed'); return paint(); },
      setScene: function (id) { state.scene = byId(id).id; return paint(); },
      canvas: canvas
    };
    paint();
    return api;
  }

  root.WLPreview = { SCENES: SCENES, artBox: artBox, render: render, mount: mount };
})(window);
