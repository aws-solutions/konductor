// SPDX-License-Identifier: Apache-2.0
// The middle part of the simulator page's script, after draw.js and logic.js and before client.js: the builders of the page's
// panels (a step row, a compare column, the what-if panel). They only make DOM nodes with draw.js's helpers; client.js owns the
// state and decides when to draw.

/**
 * The panel builders for one page. `c` is `{ data, ui, $, render }`: the page's data block, its shared state (plant, task, arm,
 * cursor), the element lookup, and a function that redraws the page (called when a step row is clicked). Returns
 * `{ plantPicture, stepRow, compareColumn, drawWhatIf, fillSelect }`.
 */
function makeViews(c) {
  const { data, ui, $ } = c;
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
    row.addEventListener('click', () => { ui.cursor = i + 1; c.render(); });
    return row;
  }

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
  return { plantPicture, stepRow, compareColumn, drawWhatIf, fillSelect };
}
