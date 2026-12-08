// SPDX-License-Identifier: Apache-2.0
// The 3D replay's script (B-041). Nothing runs until a reader presses "Load the 3D replay". It then unpacks the MuJoCo 3.13.0
// WebAssembly build that the page carries (r3d-js, r3d-wasm), loads each run's cell model, and for every frame sets the logged
// qpos, calls mj_forward and draws the result on the canvas (geom.js). The physics is never stepped. It fetches nothing.
// The scrub, play, turn and zoom rules are in player.js (tested); this file only wires them to the page.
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

  function start(lane, mj) {
    var $ = function (name) { return document.getElementById('r3d-' + name + '-' + lane); };
    var replay = JSON.parse($('data').textContent);
    var canvas = $('canvas'), ctx = canvas.getContext('2d'), slider = $('slider'), time = $('time'), play = $('play');
    var model = mj.MjModel.from_xml_string(replay.xml), data = new mj.MjData(model);
    var view = Object.assign({}, DEFAULT_VIEW), at = { index: 0, clock: 0 }, playing = false, last = 0, drag = null;

    function draw() {
      var frame = replay.frames[at.index];
      if (frame.qpos.length !== model.nq) { time.textContent = 'frame ' + at.index + ' has ' + frame.qpos.length + ' joint values, the model has ' + model.nq; return; }
      var polys = G.frameScene(mj, model, data, frame.qpos, P.intruderPos(frame.intruder_mm));
      G.paint(ctx, G.drawList(polys, G.camera(view, canvas.width, canvas.height)), canvas.width, canvas.height);
      slider.value = at.index;
      time.textContent = (frame.t_ms / 1000).toFixed(2) + ' s  (frame ' + (at.index + 1) + ' of ' + replay.frames.length + ')';
    }
    function pause() { playing = false; play.textContent = 'Play'; }
    function show(wanted) { at = P.jump(replay.frames, wanted); draw(); }
    function tick(now) {
      if (!playing) return;
      at = P.advance(replay.frames, at, now - last);
      last = now;
      draw();
      if (at.done) pause(); else requestAnimationFrame(tick);
    }

    play.addEventListener('click', function () {
      if (playing) { pause(); return; }
      if (at.index >= replay.frames.length - 1) show(0);
      playing = true;
      play.textContent = 'Pause';
      last = performance.now();
      requestAnimationFrame(tick);
    });
    slider.addEventListener('input', function () { pause(); show(Number(slider.value)); });
    Array.prototype.forEach.call(document.querySelectorAll('#r3d-body-' + lane + ' .r3d-moment'), function (b) {
      b.addEventListener('click', function () { pause(); show(Number(b.getAttribute('data-index'))); });
    });
    canvas.addEventListener('pointerdown', function (e) { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointerup', function () { drag = null; });
    canvas.addEventListener('pointermove', function (e) {
      if (!drag) return;
      view = P.orbit(view, e.clientX - drag.x, e.clientY - drag.y);
      drag = { x: e.clientX, y: e.clientY };
      draw();
    });
    canvas.addEventListener('wheel', function (e) { e.preventDefault(); view = P.zoom(view, e.deltaY); draw(); }, { passive: false });
    show(0);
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
        start(lane, mj);
      }).catch(function (e) {
        load.textContent = 'The 3D replay could not start: ' + (e && e.message ? e.message : e);
      });
    });
  });
})();
