// SPDX-License-Identifier: Apache-2.0
// The 3D replay's script (B-041). Nothing runs until a reader presses "Load the 3D replay". It then unpacks the MuJoCo 3.13.0
// WebAssembly build that the page carries (r3d-js, r3d-wasm), loads each run's cell model, and for every frame sets the logged
// qpos, calls mj_forward and draws the result on the canvas (geom.js). The physics is never stepped. It fetches nothing.
// The scrub, play, turn and zoom rules are in player.js (tested); this file only wires them to the page.
// `window.Replay3dView` is the part another page can reuse (`bench sim`, B-044 v2): `loadEngine()` and `create(mj, els, replay)`.
(function () {
  var G = window.Replay3dGeom;
  var P = window.Replay3dPlayer;
  var engine = null;
  var DEFAULT_VIEW = { yaw: 0.9, pitch: 0.45, dist: 0.75, target: [0.15, 0, 0.12] };

  function bytesOf(id) {
    var bin = atob(document.getElementById(id).textContent);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** The MuJoCo module, loaded once: the glue is imported from a blob, the wasm is gunzipped from the page. */
  function loadEngine() {
    if (!engine) {
      engine = (async function () {
        var gz = new Blob([bytesOf('r3d-wasm')]).stream().pipeThrough(new DecompressionStream('gzip'));
        var wasm = new Uint8Array(await new Response(gz).arrayBuffer());
        var url = URL.createObjectURL(new Blob([bytesOf('r3d-js')], { type: 'text/javascript' }));
        var mod = await import(url);
        return mod.default({ wasmBinary: wasm });
      })();
    }
    return engine;
  }

  /**
   * A view on `els.canvas` (and `els.time`, the optional `els.slider` and `els.play`) of `replay` ({xml, frames}) in the MuJoCo
   * module `mj`. Returns `{show(index), setReplay(replay), pause()}`; `show` draws frame `index` (kept inside the frames).
   * `setReplay` swaps in another run: it loads that run's model when its xml differs.
   */
  function create(mj, els, replay) {
    var canvas = els.canvas, ctx = canvas.getContext('2d'), slider = els.slider, time = els.time, play = els.play;
    var model = null, data = null, loadedXml = null;
    var view = Object.assign({}, DEFAULT_VIEW), at = { index: 0, clock: 0 }, playing = false, last = 0, drag = null;

    function useModel() {
      if (replay.xml === loadedXml) return;
      if (model) { data.delete(); model.delete(); }
      model = mj.MjModel.from_xml_string(replay.xml);
      data = new mj.MjData(model);
      loadedXml = replay.xml;
    }
    function draw() {
      var frame = replay.frames[at.index];
      if (frame.qpos.length !== model.nq) { time.textContent = 'frame ' + at.index + ' has ' + frame.qpos.length + ' joint values, the model has ' + model.nq; return; }
      var polys = G.frameScene(mj, model, data, frame.qpos, P.intruderPos(frame.intruder_mm));
      G.paint(ctx, G.drawList(polys, G.camera(view, canvas.width, canvas.height)), canvas.width, canvas.height);
      if (slider) slider.value = at.index;
      time.textContent = (frame.t_ms / 1000).toFixed(2) + ' s  (frame ' + (at.index + 1) + ' of ' + replay.frames.length + ')' +
        (replay.moments && replay.moments.length ? '  last key moment: ' + P.momentText(P.momentAt(replay.moments, at.index)) : '');
      canvas.setAttribute('data-frame', String(at.index));
    }
    function pause() { playing = false; if (play) play.textContent = 'Play'; }
    function show(wanted) { at = P.jump(replay.frames, wanted); draw(); }
    function tick(now) {
      if (!playing) return;
      at = P.advance(replay.frames, at, now - last);
      last = now;
      draw();
      if (at.done) pause(); else requestAnimationFrame(tick);
    }

    if (play) play.addEventListener('click', function () {
      if (playing) { pause(); return; }
      if (at.index >= replay.frames.length - 1) show(0);
      playing = true;
      play.textContent = 'Pause';
      last = performance.now();
      requestAnimationFrame(tick);
    });
    if (slider) slider.addEventListener('input', function () { pause(); show(Number(slider.value)); });
    canvas.addEventListener('pointerdown', function (e) { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointerup', function () { drag = null; });
    canvas.addEventListener('pointermove', function (e) {
      if (!drag) return;
      view = P.orbit(view, e.clientX - drag.x, e.clientY - drag.y);
      drag = { x: e.clientX, y: e.clientY };
      draw();
    });
    canvas.addEventListener('wheel', function (e) { e.preventDefault(); view = P.zoom(view, e.deltaY); draw(); }, { passive: false });
    useModel();
    return {
      show: show, pause: pause,
      setReplay: function (next) { pause(); replay = next; useModel(); },
    };
  }

  window.Replay3dView = { loadEngine: loadEngine, create: create };
})();

// The trace page's wiring: the lanes' "Load the 3D replay" buttons, using the view above.
(function () {
  var loadEngine = window.Replay3dView.loadEngine;
  var create = window.Replay3dView.create;

  /** One trace-page lane: its elements by id, its data block, and a moment button per key moment. */
  function startLane(lane, mj) {
    var $ = function (name) { return document.getElementById('r3d-' + name + '-' + lane); };
    var replay = JSON.parse($('data').textContent);
    var v = create(mj, { canvas: $('canvas'), slider: $('slider'), time: $('time'), play: $('play') }, replay);
    Array.prototype.forEach.call(document.querySelectorAll('#r3d-body-' + lane + ' .r3d-moment'), function (b) {
      b.addEventListener('click', function () { v.pause(); v.show(Number(b.getAttribute('data-index'))); });
    });
    v.show(0);
  }

  Array.prototype.forEach.call(document.querySelectorAll('.r3d'), function (box) {
    var lane = box.getAttribute('data-lane');
    var load = document.getElementById('r3d-load-' + lane);
    load.addEventListener('click', function () {
      load.disabled = true;
      load.textContent = 'Loading...';
      loadEngine().then(function (mj) {
        document.getElementById('r3d-body-' + lane).hidden = false;
        load.hidden = true;
        startLane(lane, mj);
      }).catch(function (e) {
        load.textContent = 'The 3D replay could not start: ' + (e && e.message ? e.message : e);
      });
    });
  });
})();
