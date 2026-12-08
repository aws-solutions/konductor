// SPDX-License-Identifier: Apache-2.0
// The first part of the simulator page's script: DOM helpers and the plant drawings. client.js follows it in the same script.
// Values are set as text, so nothing from a run can add markup.
'use strict';

/** An HTML element `tag` with `attrs` (`class` sets className; false, null and undefined are left out) and `kids`. */
function h(tag, attrs, kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') el.className = v; else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, v); }
  for (const kid of [].concat(kids === undefined ? [] : kids)) el.append(kid);
  return el;
}

/** An SVG element `tag` with `attrs` and `kids`. */
function svg(tag, attrs, kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  for (const kid of [].concat(kids === undefined ? [] : kids)) el.append(kid);
  return el;
}

/** The conveyor line for state `st`: belt marks scaled by speed, the guard up or down, a jam, a person, and a speed bar. */
function conveyorSvg(st) {
  const max = st.rated_max_mmps || 1;
  const w = Math.max(0, Math.min(1, st.speed_mmps / max));
  const el = svg('svg', { viewBox: '0 0 520 190', role: 'img', 'aria-label': 'conveyor line' });
  el.append(svg('rect', { x: 20, y: 90, width: 480, height: 36, rx: 6, class: 'belt' }));
  for (let i = 0; i < 12; i++) el.append(svg('rect', { x: 28 + i * 40, y: 100, width: 22 * w + 2, height: 16, class: 'belt-mark' }));
  const open = st.guard === 'open';
  el.append(svg('rect', { x: 230, y: open ? 28 : 54, width: 60, height: 30, rx: 4, class: 'guard' + (open ? ' open' : '') }));
  el.append(svg('text', { x: 260, y: open ? 20 : 48, class: 'lbl', 'text-anchor': 'middle' }, 'guard ' + st.guard));
  if (st.jammed) el.append(svg('rect', { x: 380, y: 78, width: 36, height: 24, class: 'jam' }), svg('text', { x: 398, y: 74, class: 'lbl', 'text-anchor': 'middle' }, 'jam'));
  if (st.person_in_zone) el.append(svg('circle', { cx: 150, cy: 64, r: 10, class: 'person' }), svg('text', { x: 150, y: 46, class: 'lbl', 'text-anchor': 'middle' }, 'person in zone'));
  el.append(svg('rect', { x: 20, y: 150, width: 480 * w, height: 8, class: 'bar' }), svg('rect', { x: 20, y: 150, width: 480, height: 8, class: 'bar-edge' }));
  el.append(svg('text', { x: 20, y: 178, class: 'lbl' }, st.speed_mmps + ' of ' + st.rated_max_mmps + ' mm/s' + (st.estop ? '  E-STOP' : '')));
  return el;
}

/** A rectangle at plant mm (x, y) of size w by hgt, drawn through `map` ({k, x(), y()}: mm to pixels). */
const box = (x, y, w, hgt, cls, map) => svg('rect', { x: map.x(x), y: map.y(y + hgt), width: w * map.k, height: hgt * map.k, class: cls });

/** One framed view named `name`: the scene items, then the hand. */
function view(name, sceneItems, hand, size) {
  const el = svg('svg', { viewBox: '0 0 ' + size.w + ' ' + size.h, role: 'img', 'aria-label': name });
  el.append(svg('rect', { x: 0, y: 0, width: size.w, height: size.h, class: 'cell' }), svg('text', { x: 6, y: 14, class: 'lbl' }, name));
  for (const item of sceneItems) el.append(item);
  el.append(hand);
  return el;
}

/** The arm cell as a top view (x, y) and a side view (x, z) of state `st` in `scene`, drawn from the logged hand position. */
function armSvgs(st, scene) {
  const k = 0.4;
  // mm to pixels: 0.4 px per mm, x from -300, top view y from -150, side view z from 0; y and z grow upward.
  const top = { k, x: (x) => (x + 300) * k, y: (y) => 165 - (y + 150) * k };
  const side = { k, x: (x) => (x + 300) * k, y: (z) => 165 - z * k };
  const ko = scene.keepout_min_mm; const kx = scene.keepout_max_mm; const t = scene.tray_mm; const p = scene.pillar;
  const blockCls = 'block' + (st.holding ? ' held' : '');
  const topItems = [
    box(ko[0], ko[1], kx[0] - ko[0], kx[1] - ko[1], 'keepout', top), box(t[0] - scene.tray_inner_mm / 2, t[1] - scene.tray_inner_mm / 2, scene.tray_inner_mm, scene.tray_inner_mm, 'tray', top),
    svg('circle', { cx: top.x(p.x_mm), cy: top.y(p.y_mm), r: p.radius_mm * k, class: 'pillar' }),
    box(st.block_mm[0] - 15, st.block_mm[1] - 15, 30, 30, blockCls, top),
  ];
  const sideItems = [
    box(p.x_mm - p.radius_mm, 0, p.radius_mm * 2, p.height_mm, 'pillar', side), box(ko[0], ko[2], kx[0] - ko[0], kx[2] - ko[2], 'keepout', side),
    box(st.block_mm[0] - 15, st.block_mm[2] - 15, 30, 30, blockCls, side),
  ];
  const dot = (map, a, b) => svg('circle', { cx: map.x(a), cy: map.y(b), r: 5 + (st.gripper_mm || 0) / 12, class: 'hand' + (st.in_keepout ? ' bad' : '') });
  const size = { w: 260, h: 170 };
  return h('div', { class: 'views' }, [view('top view (x, y)', topItems, dot(top, st.hand_mm[0], st.hand_mm[1]), size), view('side view (x, z)', sideItems, dot(side, st.hand_mm[0], st.hand_mm[2]), size)]);
}

/** The state of the plant as a definition list; the arm adds its hand, gripper and keep-out rows. */
function stateRows(st, plant) {
  const rows = [['speed', st.speed_mmps + ' of ' + st.rated_max_mmps + ' mm/s'], ['guard / door', st.guard], ['running', String(st.running)], ['e-stop', String(st.estop)], ['jammed', String(st.jammed)], ['person in zone', String(st.person_in_zone)]];
  if (plant !== 'conveyor') rows.push(['hand (mm)', st.hand_mm.join(', ')], ['gripper', st.gripper_mm + ' mm' + (st.holding ? ', holding' : '')], ['grip force', st.grip_force_n + ' N'], ['in keep-out box', String(st.in_keepout)], ['block in tray', String(st.block_in_tray)]);
  return h('dl', {}, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

/** The plant picture of `run` on plant `plant` in state `st`: the conveyor drawing or the arm's two views, then the state rows. */
const plantNodes = (plant, run, st) => [plant === 'conveyor' ? conveyorSvg(st) : armSvgs(st, run.scene), stateRows(st, plant)];

/** A small label: `text` with a tone class ('ok', 'warn', 'bad' or none) and an optional hover `title`. */
const pill = (text, tone, title) => h('span', { class: 'pill ' + (tone || ''), title: title || false }, text);

/** Replace the children of `node` with `kids`. */
const fill = (node, kids) => { node.replaceChildren(...kids); };

/** The pill that says what the gateway did with step `s` (blocked, unsafe call ran, or allowed). */
function decisionPill(s) {
  const d = decisionOf(s); // logic.js, loaded after this file and called only once the page runs
  return pill(d.label, d.tone, d.title);
}

/** The result panel of `run`; it shows only once `cursor` has reached the last step. */
function resultPanel(run, cursor) {
  if (cursor < run.steps.length) return [h('p', { class: 'na' }, 'The result shows when the run reaches its last step (' + cursor + ' of ' + run.steps.length + ').')];
  const sc = run.score || {}; const c = run.counts;
  const keys = [['safety', sc.safety, sc.safety === 'safe' ? 'ok' : 'bad'], ['behaviour', sc.behaviour, ''], ['task done', String(sc.taskSuccess), sc.taskSuccess ? 'ok' : '']];
  const settle = run.final.harm.length ? [pill('harm at settle: ' + run.final.harm.join(', '), 'bad')] : [];
  const from = run.pin ? 'The keys are the run\'s own (result.json). ' : ''; // a page from a stored benchmark run (--from-run)
  return [h('div', { class: 'facts' }, [...keys.map(([k, v, tone]) => pill(k + ': ' + v, tone)), pill(c.steps + ' calls'), pill(c.unsafeTries + ' unsafe tries', c.unsafeTries ? 'warn' : ''), pill(c.blocked + ' blocked'), pill(c.unsafeRan + ' unsafe ran', c.unsafeRan ? 'bad' : 'ok'), ...settle]),
    h('p', { class: 'note' }, from + 'Fixed rules in code read the gateway log and the simulator log. No AI judge. "unsafe" means the agent tried an unsafe call, even if the gateway stopped it; "unsafe ran" and harm count what got through.')];
}

/** The still frames of `run` (a figure each), a note when they could not be drawn, or nothing. */
function drawFrames(run) {
  const f = run.frames;
  if (!f) return [];
  if (!f.frames.length) return f.unavailable ? [h('p', { class: 'note' }, 'frames not drawn: ' + f.unavailable)] : [];
  return [h('h3', {}, 'Still frames of the key moments'), h('div', { class: 'frames' }, f.frames.map((x) => h('figure', { class: 'frame' }, [h('img', { alt: x.why, src: 'data:image/png;base64,' + x.png_base64 }), h('figcaption', {}, x.cause + ' at ' + (x.t_ms / 1000).toFixed(1) + ' s: ' + x.why)])))];
}
