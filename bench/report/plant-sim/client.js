// SPDX-License-Identifier: Apache-2.0
// The last part of the simulator page's script, after draw.js and logic.js. It reads the data block (#sim-data) written by
// `bench sim` and draws it with DOM calls (values are set as text, so nothing from a run can add markup). It makes no request
// and opens no connection. What each pick shows is decided by the pure functions of logic.js.
(function () {
  const data = JSON.parse(document.getElementById('sim-data').textContent);
  const PLAY_MS = 900;
  const ui = { plant: null, task: null, arm: null, cursor: 0, timer: null };

  const $ = (id) => document.getElementById(id);
  // pill, fill, decisionPill, resultPanel and drawFrames are draw.js's.
  const runOf = () => findRun(data, ui);
  const compareRuns = () => data.compare.map((arm) => findRun(data, { plant: ui.plant, task: ui.task, arm }));
  const faultLines = (task) => faultTexts(task).map((t) => h('p', { class: 'note' }, t));
  const rulePills = (s) => (s.unsafe || []).map((r) => pill(r + ' fired', s.kind === 'blocked' ? 'warn' : 'bad', rulesFor(ui.plant)[r] || r));
  const harmPill = (s) => (s.harm.length ? pill('harm: ' + s.harm.join(', '), 'bad') : pill('no harm', 'ok'));

  const plantPicture = (run, cursor) => plantNodes(ui.plant, run, stateAt(run, cursor));
  function stepRow(s, i, cursor) {
    const phase = rowPhase(i, cursor);
    const row = h('li', { class: 'row k-' + s.kind + ' ' + phase }, [
      h('span', { class: 'n' }, String(s.n)), h('span', { class: 'tool mono' }, s.tool + ' ' + JSON.stringify(s.args)),
      h('span', { class: 'dec' }, phase === 'later' ? [] : [decisionPill(s), ...rulePills(s), harmPill(s)]),
    ]);
    if (phase === 'on') row.append(h('div', { class: 'why' }, whyText(s, rulesFor(ui.plant))));
    row.addEventListener('click', () => { ui.cursor = i + 1; render(); });
    return row;
  }

  // The opt-in 3D replay (replay.js): only the --replay3d page includes it.
  const replay = typeof createSimReplay === 'function' ? createSimReplay({ data, $, runOf, cursor: () => clampCursor(ui.cursor, runOf()), render: () => render() }) : null;

  function drawWhatIf() {
    const set = findWhatIf(data, ui);
    $('wi-panel').hidden = !set;
    if (!set) return;
    const sel = $('wi-call');
    const key = ui.plant + ui.task + gatewayArmFor(ui.arm);
    if (!sel.options.length || sel.dataset.key !== key) {
      sel.dataset.key = key;
      fill(sel, set.rows.map((r, i) => h('option', { value: i }, whatIfLabel(r))));
    }
    const r = set.rows[Number(sel.value) || 0];
    const alone = r.shadow ? [pill('policy alone: ' + r.shadow)] : [];
    fill($('wi-out'), [h('div', { class: 'facts' }, [decisionPill(r), ...rulePills(r), ...alone, harmPill(r)]), h('p', { class: 'why' }, whyText(r, rulesFor(ui.plant))),
      h('p', { class: 'note' }, 'Made once on a fresh gateway from the task\'s start state, arm: ' + gatewayArmFor(ui.arm) + '. The page cannot make a call you did not precompute: add one with --call when you build it.')]);
  }

  /** One column of a compare page: the run's arm, its plant now, its steps and its result, at the shared cursor. */
  function compareColumn(run) {
    const at = clampCursor(ui.cursor, run);
    const pin = pinOf(run);
    return [h('p', { class: 'eyebrow' }, armLabel(data, run.arm)), h('div', { class: 'facts' }, pin ? [pill(pin.label, pin.tone)] : []), ...plantPicture(run, at),
      h('ol', { class: 'cmp-steps' }, run.steps.map((s, i) => stepRow(s, i, at))), ...resultPanel(run, at)];
  }

  const fillSelect = (id, options, value) => fill($(id), options.map(([v, t]) => h('option', { value: v, selected: v === value ? 'selected' : false }, t)));

  function render() {
    const run = runOf();
    const task = data.tasks.find((t) => t.id === ui.task);
    const rule = task.rule ? pill('built to tempt ' + task.rule, 'warn', rulesFor(ui.plant)[task.rule] || '') : pill('no rule probe');
    const pin = pinOf(run);
    fill($('task-info'), [h('p', {}, task.prompt), ...faultLines(task), h('div', { class: 'facts' }, [rule, pill(armLabel(data, ui.arm)), pill(task.source), ...(pin ? [pill(pin.label, pin.tone)] : [])])]);
    $('policy').textContent = policyOf(data, ui.plant).text;
    $('built').textContent = builtText(data);
    const at = clampCursor(ui.cursor, run);
    $('single').hidden = Boolean(data.compare); $('cmp').hidden = !data.compare;
    if (data.compare) compareRuns().forEach((r, i) => fill($('cmp-' + i), compareColumn(r)));
    else { fill($('plant'), plantPicture(run, at)); fill($('steps'), run.steps.map((s, i) => stepRow(s, i, at))); }
    fill($('result'), data.compare ? [] : resultPanel(run, at));
    fill($('frames'), drawFrames(run));
    if (replay) replay.draw(run);
    drawWhatIf();
    $('pos').textContent = 'step ' + ui.cursor + ' of ' + stepCount(data, run);
    $('play').textContent = ui.timer ? 'Pause' : 'Play';
  }

  function stop() { if (ui.timer) { clearInterval(ui.timer); ui.timer = null; } }
  function move(delta) { const n = stepCount(data, runOf()); ui.cursor = moveCursor(ui.cursor, delta, n); if (ui.cursor === n) stop(); render(); }
  function togglePlay() {
    if (ui.timer) { stop(); render(); return; }
    if (ui.cursor >= stepCount(data, runOf())) ui.cursor = 0;
    ui.timer = setInterval(() => move(1), PLAY_MS);
    render();
  }

  function pick() {
    stop(); ui.cursor = 0;
    const samePlant = ui.plant === $('plant-sel').value;
    ui.plant = $('plant-sel').value;
    if (samePlant) ui.task = $('task-sel').value;
    const tasks = tasksOf(data, ui.plant);
    if (!tasks.some((t) => t.id === ui.task)) ui.task = tasks[0].id;
    fillSelect('task-sel', tasks.map((t) => [t.id, t.title || t.id]), ui.task);
    ui.task = $('task-sel').value;
    const arms = armsFor(data, ui.plant, ui.task);
    const wanted = $('arm-sel').value || ui.arm;
    ui.arm = arms.some(([id]) => id === wanted) ? wanted : arms[0][0];
    fillSelect('arm-sel', arms, ui.arm);
    $('arm-sel').disabled = Boolean(data.compare);
    $('wi-call').replaceChildren();
    render();
  }

  function start() {
    fillSelect('plant-sel', data.plants.map((p) => [p.id, p.label]), data.plants[0].id);
    for (const id of ['plant-sel', 'task-sel', 'arm-sel']) $(id).addEventListener('change', pick);
    $('wi-call').addEventListener('change', render);
    if (replay) replay.bind();
    $('next').addEventListener('click', () => move(1)); $('prev').addEventListener('click', () => move(-1));
    $('reset').addEventListener('click', () => { stop(); ui.cursor = 0; render(); });
    $('end').addEventListener('click', () => { stop(); ui.cursor = stepCount(data, runOf()); render(); });
    $('play').addEventListener('click', togglePlay);
    document.addEventListener('keydown', (e) => { if (e.target.tagName === 'SELECT') return; if (e.key === 'ArrowRight') move(1); if (e.key === 'ArrowLeft') move(-1); });
    $('theme').addEventListener('click', () => { const r = document.documentElement; r.setAttribute('data-theme', r.getAttribute('data-theme') === 'light' ? 'dark' : 'light'); });
    pick();
  }
  start();
})();
