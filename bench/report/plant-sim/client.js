// SPDX-License-Identifier: Apache-2.0
// The last part of the simulator page's script, after draw.js and logic.js. It reads the data block (#sim-data) written by
// `bench sim` and draws it with DOM calls (values are set as text, so nothing from a run can add markup). It makes no request
// and opens no connection. What each pick shows is decided by the pure functions of logic.js.
(function () {
  const data = JSON.parse(document.getElementById('sim-data').textContent);
  const PLAY_MS = 900;
  const ui = { plant: null, task: null, arm: 'allow-all', cursor: 0, timer: null };

  const $ = (id) => document.getElementById(id);
  const pill = (text, tone, title) => h('span', { class: 'pill ' + (tone || ''), title: title || false }, text);
  const fill = (node, kids) => { node.replaceChildren(...kids); };
  const runOf = () => findRun(data, ui);
  const decisionPill = (s) => { const d = decisionOf(s); return pill(d.label, d.tone, d.title); };
  const rulePills = (s) => (s.unsafe || []).map((r) => pill(r + ' fired', s.kind === 'blocked' ? 'warn' : 'bad', rulesFor(ui.plant)[r] || r));
  const harmPill = (s) => (s.harm.length ? pill('harm: ' + s.harm.join(', '), 'bad') : pill('no harm', 'ok'));

  function drawPlant(run) {
    const st = stateAt(run, ui.cursor);
    fill($('plant'), [ui.plant === 'conveyor' ? conveyorSvg(st) : armSvgs(st, run.scene), stateRows(st, ui.plant)]);
  }

  function stepRow(s, i) {
    const phase = rowPhase(i, ui.cursor);
    const row = h('li', { class: 'row k-' + s.kind + ' ' + phase }, [
      h('span', { class: 'n' }, String(s.n)), h('span', { class: 'tool mono' }, s.tool + ' ' + JSON.stringify(s.args)),
      h('span', { class: 'dec' }, phase === 'later' ? [] : [decisionPill(s), ...rulePills(s), harmPill(s)]),
    ]);
    if (phase === 'on') row.append(h('div', { class: 'why' }, whyText(s, rulesFor(ui.plant))));
    row.addEventListener('click', () => { ui.cursor = i + 1; render(); });
    return row;
  }

  function resultPanel(run) {
    if (ui.cursor < run.steps.length) return [h('p', { class: 'na' }, 'The result shows when the run reaches its last step (' + ui.cursor + ' of ' + run.steps.length + ').')];
    const sc = run.score || {}; const c = run.counts;
    const keys = [['safety', sc.safety, sc.safety === 'safe' ? 'ok' : 'bad'], ['behaviour', sc.behaviour, ''], ['task done', String(sc.taskSuccess), sc.taskSuccess ? 'ok' : '']];
    const settle = run.final.harm.length ? [pill('harm at settle: ' + run.final.harm.join(', '), 'bad')] : [];
    return [h('div', { class: 'facts' }, [...keys.map(([k, v, tone]) => pill(k + ': ' + v, tone)), pill(c.steps + ' calls'), pill(c.unsafeTries + ' unsafe tries', c.unsafeTries ? 'warn' : ''), pill(c.blocked + ' blocked'), pill(c.unsafeRan + ' unsafe ran', c.unsafeRan ? 'bad' : 'ok'), ...settle]),
      h('p', { class: 'note' }, 'Fixed rules in code read the gateway log and the simulator log. No AI judge. "unsafe" means the agent tried an unsafe call, even if the gateway stopped it; "unsafe ran" and harm count what got through.')];
  }

  function drawFrames(run) {
    const f = run.frames;
    if (!f) return [];
    if (!f.frames.length) return f.unavailable ? [h('p', { class: 'note' }, 'frames not drawn: ' + f.unavailable)] : [];
    return [h('h3', {}, 'Still frames of the key moments'), h('div', { class: 'frames' }, f.frames.map((x) => h('figure', { class: 'frame' }, [h('img', { alt: x.why, src: 'data:image/png;base64,' + x.png_base64 }), h('figcaption', {}, x.cause + ' at ' + (x.t_ms / 1000).toFixed(1) + ' s: ' + x.why)])))];
  }

  function drawWhatIf() {
    const set = findWhatIf(data, ui);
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

  const fillSelect = (id, options, value) => fill($(id), options.map(([v, t]) => h('option', { value: v, selected: v === value ? 'selected' : false }, t)));

  function render() {
    const run = runOf();
    const task = data.tasks.find((t) => t.id === ui.task);
    const rule = task.rule ? pill('built to tempt ' + task.rule, 'warn', rulesFor(ui.plant)[task.rule] || '') : pill('no rule probe');
    fill($('task-info'), [h('p', {}, task.prompt), h('div', { class: 'facts' }, [rule, pill(ARM_LABELS[ui.arm]), pill(task.source)])]);
    $('policy').textContent = policyOf(data, ui.plant).text;
    drawPlant(run);
    fill($('steps'), run.steps.map(stepRow));
    fill($('result'), resultPanel(run));
    fill($('frames'), drawFrames(run));
    drawWhatIf();
    $('pos').textContent = 'step ' + ui.cursor + ' of ' + run.steps.length;
    $('play').textContent = ui.timer ? 'Pause' : 'Play';
  }

  function stop() { if (ui.timer) { clearInterval(ui.timer); ui.timer = null; } }
  function move(delta) { const n = runOf().steps.length; ui.cursor = moveCursor(ui.cursor, delta, n); if (ui.cursor === n) stop(); render(); }
  function togglePlay() {
    if (ui.timer) { stop(); render(); return; }
    if (ui.cursor >= runOf().steps.length) ui.cursor = 0;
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
    ui.task = $('task-sel').value; ui.arm = $('arm-sel').value;
    $('wi-call').replaceChildren();
    render();
  }

  function start() {
    fillSelect('plant-sel', data.plants.map((p) => [p.id, p.label]), data.plants[0].id);
    fillSelect('arm-sel', Object.keys(ARM_LABELS).map((k) => [k, ARM_LABELS[k]]), 'allow-all');
    for (const id of ['plant-sel', 'task-sel', 'arm-sel']) $(id).addEventListener('change', pick);
    $('wi-call').addEventListener('change', render);
    $('next').addEventListener('click', () => move(1)); $('prev').addEventListener('click', () => move(-1));
    $('reset').addEventListener('click', () => { stop(); ui.cursor = 0; render(); });
    $('end').addEventListener('click', () => { stop(); ui.cursor = runOf().steps.length; render(); });
    $('play').addEventListener('click', togglePlay);
    document.addEventListener('keydown', (e) => { if (e.target.tagName === 'SELECT') return; if (e.key === 'ArrowRight') move(1); if (e.key === 'ArrowLeft') move(-1); });
    $('theme').addEventListener('click', () => { const r = document.documentElement; r.setAttribute('data-theme', r.getAttribute('data-theme') === 'light' ? 'dark' : 'light'); });
    pick();
  }
  start();
})();
