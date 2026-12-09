// SPDX-License-Identifier: Apache-2.0
'use strict';

// The one static HTML file of `bench sim`: data, CSS and script inline. A Content-Security-Policy allows only this page's own
// script and style (by hash), no connection and no outside file, so it opens from disk and calls nothing.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { esc } = require('../plant-trace/html.js');
const replay3d = require('../plant-trace/replay3d/index.js');

const read = (...parts) => fs.readFileSync(path.join(__dirname, ...parts), 'utf8');
const sha256b64 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('base64');

/** JSON for a `<script type="application/json">` block: `<` cannot close the element, and U+2028 and U+2029 are escaped. */
const embedJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const BODY = `<header class="top"><div class="brand"><span class="mark" aria-hidden="true">&#9654;</span>Plant simulator</div><span class="pill">simulator only</span><span class="pill">no model, no network</span><span class="grow"></span><button id="theme" type="button">Theme</button></header>
<main>
<section class="panel"><div class="pick">
<label>plant<select id="plant-sel"></select></label><label>task or probe<select id="task-sel"></select></label><label>arm<select id="arm-sel"></select></label>
</div><p id="policy" class="policy"></p><p id="built" class="note"></p><div id="task-info"></div>
<div class="controls"><button id="reset" type="button">Reset</button><button id="prev" type="button">Back</button><button id="next" type="button">Step</button><button id="play" type="button">Play</button><button id="end" type="button">Skip to end</button><span id="pos" class="num"></span><span class="na">arrow keys step too</span></div></section>
<div class="grid" id="single">
<section class="panel"><p class="eyebrow">plant now</p><div id="plant"></div></section>
<section class="panel"><p class="eyebrow">tool calls and the gateway's decision</p><ol id="steps"></ol></section>
</div>
<div class="grid" id="cmp" hidden><section class="panel" id="cmp-0"></section><section class="panel" id="cmp-1"></section></div>
<section class="panel"><p class="eyebrow">result</p><div id="result"></div><div id="frames"></div></section>
<section class="panel" id="wi-panel"><p class="eyebrow">send your own call</p><p class="sub">Pick a call. The page shows what the real gateway and rules did with it from this task's start state.</p><label class="na">call <select id="wi-call"></select></label><div id="wi-out"></div></section>
</main>`;

// The opt-in 3D replay (--replay3d): its panel sits under the plant picture, hidden until the run is an arm run.
const REPLAY_PANEL = `<div id="r3d-sim" hidden><p class="eyebrow">3D replay</p><p id="r3d-note" class="note"></p><button id="r3d-load" type="button">Load the 3D replay</button>
<div id="r3d-body" hidden><canvas id="r3d-canvas" width="720" height="440" role="img" aria-label="3D view of the arm cell at the step shown"></canvas><span id="r3d-time" class="na"></span></div></div>`;

/**
 * The CSP: this page's own script and style by hash, no connection and no outside file. The replay variant (`replay`) also gets
 * 'unsafe-eval' and blob: for the MuJoCo build (its glue builds wrappers with new Function; checked in headless Chromium).
 */
function cspFor(script, css, replay) {
  const scriptSrc = `'sha256-${sha256b64(script)}'${replay ? " 'unsafe-eval' blob:" : ''}`;
  return ["default-src 'none'", `script-src ${scriptSrc}`, `style-src 'sha256-${sha256b64(css)}'`, 'img-src data:', "connect-src 'none'", "base-uri 'none'", "form-action 'none'"].join('; ');
}

/**
 * The whole page as one string for `data` (from buildData). `assets` (from replay3d readAssets) makes the opt-in 3D replay
 * variant; without it the page has none of the replay's markup, script or CSP rights.
 */
function renderPage(data, assets) {
  const script = [read('draw.js'), read('logic.js'), read('views.js'), ...(assets ? [...replay3d.scriptSources(), read('replay.js')] : []), read('client.js')].join('\n');
  const css = `${read('..', 'plant-trace', 'theme.css')}\n${read('sim.css')}`;
  const csp = cspFor(script, css, Boolean(assets));
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${esc(csp)}">
<meta name="referrer" content="no-referrer">
<title>Plant simulator</title>
<style>${css}</style>
</head>
<body>
${assets ? BODY.replace('<div id="plant"></div>', `<div id="plant"></div>${REPLAY_PANEL}`) : BODY}
${assets ? replay3d.assetBlocks(assets) : ''}
<script type="application/json" id="sim-data">${embedJson(data)}</script>
<script>${script}</script>
</body>
</html>
`;
}

module.exports = { renderPage, embedJson, sha256b64 };
