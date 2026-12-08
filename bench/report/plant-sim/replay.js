// SPDX-License-Identifier: Apache-2.0
// The simulator page's 3D replay part (`bench sim --replay3d`, B-044 v2). The page script includes this file only in the replay
// variant, after the plant-trace replay3d scripts (window.Replay3dView) and before client.js, which calls it when it is there.
// It shows the replay frame of the step the reader is on (logic.js replayFrameAt). It fetches nothing.

/**
 * The 3D replay of the page. `page` gives `{data, $, runOf, cursor, render}`: the page data, the element finder, the run on screen,
 * the step cursor and the page's own redraw. Returns `{bind(), draw(run)}`: `bind` wires the load button, `draw` shows the frame.
 */
function createSimReplay(page) {
  var state = { view: null, run: null };
  var replayOf = function (run) { return { xml: page.data.models[run.replay.model], frames: run.replay.frames }; };

  /** Shows the frame the step on screen ended with; swaps the model when the pick changed to another run. */
  function draw(run) {
    var box = page.$('r3d-sim');
    box.hidden = !run.replay;
    if (!run.replay) return;
    var gone = run.replay.unavailable;
    page.$('r3d-note').textContent = gone ? '3D replay not drawn: ' + gone : 'Drawn in this page by the MuJoCo 3.13.0 WebAssembly build from the logged poses. It shows the frame the step above ended with.';
    page.$('r3d-load').hidden = Boolean(gone) || Boolean(state.view);
    if (!state.view || gone) return;
    if (state.run !== run) { state.view.setReplay(replayOf(run)); state.run = run; }
    state.view.show(replayFrameAt(run, page.cursor()));
  }

  function load() {
    var button = page.$('r3d-load');
    button.disabled = true;
    button.textContent = 'Loading...';
    window.Replay3dView.loadEngine().then(function (mj) {
      page.$('r3d-body').hidden = false;
      state.view = window.Replay3dView.create(mj, { canvas: page.$('r3d-canvas'), time: page.$('r3d-time') }, replayOf(page.runOf()));
      state.run = page.runOf();
      page.render();
    }).catch(function (e) { button.textContent = 'The 3D replay could not start: ' + (e && e.message ? e.message : e); });
  }

  return { draw: draw, bind: function () { page.$('r3d-load').addEventListener('click', load); } };
}
