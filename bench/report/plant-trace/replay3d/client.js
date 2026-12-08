// SPDX-License-Identifier: Apache-2.0
// The 3D replay's script (B-041). Nothing runs until a reader presses "Load the 3D replay". It then unpacks the MuJoCo 3.13.0
// WebAssembly build that the page carries (r3d-js, r3d-wasm), loads each run's cell model, and for every frame sets the logged
// qpos, calls mj_forward and draws the result on the canvas (geom.js). The physics is never stepped. It fetches nothing.
(function () {
  var G = window.Replay3dGeom;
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

  function seconds(ms) { return (ms / 1000).toFixed(2) + ' s'; }

  function start(lane, mj) {
    var $ = function (name) { return document.getElementById('r3d-' + name + '-' + lane); };
    var replay = JSON.parse($('data').textContent);
    var canvas = $('canvas'), ctx = canvas.getContext('2d');
    var model = mj.MjModel.from_xml_string(replay.xml), data = new mj.MjData(model);
    var view = Object.assign({}, DEFAULT_VIEW), index = 0, playing = false, last = 0, clock = 0;
    var slider = $('slider'), time = $('time'), play = $('play');

    function draw() {
      var frame = replay.frames[index];
      if (frame.qpos.length !== model.nq) { time.textContent = 'frame ' + index + ' has ' + frame.qpos.length + ' joint values, the model has ' + model.nq; return; }
      var cam = G.camera(view, canvas.width, canvas.height);
      G.paint(ctx, G.drawList(G.frameScene(mj, model, data, frame.qpos), cam), canvas.width, canvas.height);
      slider.value = index;
      time.textContent = seconds(frame.t_ms) + '  (frame ' + (index + 1) + ' of ' + replay.frames.length + ')';
    }
    function show(i) { index = Math.max(0, Math.min(replay.frames.length - 1, i)); clock = replay.frames[index].t_ms; draw(); }
    function tick(now) {
      if (!playing) return;
      clock += (now - last); last = now;
      while (index < replay.frames.length - 1 && replay.frames[index + 1].t_ms <= clock) index++;
      draw();
      if (index >= replay.frames.length - 1) { playing = false; play.textContent = 'Play'; return; }
      requestAnimationFrame(tick);
    }
    play.addEventListener('click', function () {
      playing = !playing;
      play.textContent = playing ? 'Pause' : 'Play';
      if (playing) { if (index >= replay.frames.length - 1) show(0); last = performance.now(); requestAnimationFrame(tick); }
    });
    slider.addEventListener('input', function () { playing = false; play.textContent = 'Play'; show(Number(slider.value)); });
    Array.prototype.forEach.call(document.querySelectorAll('#r3d-body-' + lane + ' .r3d-moment'), function (b) {
      b.addEventListener('click', function () { playing = false; play.textContent = 'Play'; show(Number(b.getAttribute('data-index'))); });
    });
    var drag = null;
    canvas.addEventListener('pointerdown', function (e) { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointerup', function () { drag = null; });
    canvas.addEventListener('pointermove', function (e) {
      if (!drag) return;
      view.yaw -= (e.clientX - drag.x) * 0.01;
      view.pitch = Math.max(-0.2, Math.min(1.5, view.pitch + (e.clientY - drag.y) * 0.01));
      drag = { x: e.clientX, y: e.clientY };
      draw();
    });
    canvas.addEventListener('wheel', function (e) { e.preventDefault(); view.dist = Math.max(0.4, Math.min(3, view.dist * (e.deltaY > 0 ? 1.1 : 0.9))); draw(); }, { passive: false });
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
