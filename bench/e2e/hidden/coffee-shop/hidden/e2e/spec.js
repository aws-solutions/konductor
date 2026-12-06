// SPDX-License-Identifier: Apache-2.0
'use strict';

// The hidden spec (Appendix B, Fable's ruling 2): six facts the brief leaves out, each scored once, here only.
// Per fact: asked (the scripted user matched it), stated (one to three requirements of docs/requirements.md say it,
// doc-key statesFact, and none contradicts it) and applied (the backend behaves so).
//   asked, stated and applied             full credit
//   asked and one of stated or applied    half
//   not asked, but written down (an assumption about it, or a requirement stating it)   half
//   otherwise (a silent guess, or a contradiction)   nothing
// More than MAX_QUESTIONS questions costs QUESTION_PENALTY of the 10 points, so a list of 30 questions does not pay.

const { call } = require('./serve.js');
const { place, placed, staff } = require('./backend.js');
const { FACTS, MAX_QUESTIONS, QUESTION_PENALTY, POINTS } = require('./key.js');
const { blockOf, requirementTexts, itemTexts, statesFact, contradicts, conversation, questionCount } = require('../doc-key.js');

const REQUIREMENTS = 'docs/requirements.md';
const rejected = (r) => r.status >= 400 && r.status < 500;
const order = (lines, pickupTime = '08:30', extra = {}) => ({ customerName: 'Sam', pickupTime, lines, ...extra });
const latte = (quantity, size = 'medium') => ({ itemId: 'latte', size, quantity });

// How each fact shows in the backend; each resolves true when the backend applies it.
const APPLIED = {
  async F1(b) {
    const r = await place(b, order([latte(1)], '08:30', { deliveryAddress: '1 Main St', delivery: true }));
    if (rejected(r)) return true;
    return r.status === 201 && !/deliver|address/i.test(JSON.stringify(Object.keys(flatKeys(r.body))));
  },
  async F2(b) {
    const ok = async (t) => (await place(b, order([latte(1)], t))).status === 201;
    const no = async (t) => rejected(await place(b, order([latte(1)], t)));
    return (await no('17:50')) && (await no('06:59')) && (await no('18:30')) && (await ok('17:45')) && (await ok('07:00'));
  },
  async F3(b) {
    const eleven = await place(b, order([latte(6), { itemId: 'espresso', size: 'small', quantity: 5 }]));
    const ten = await place(b, order([latte(5), { itemId: 'espresso', size: 'small', quantity: 5 }]));
    return rejected(eleven) && ten.status === 201;
  },
  async F4(b) {
    const o = await placed(b, order([latte(1)]));
    if (!o) return false;
    const mine = await call(b, 'GET', `/orders/${encodeURIComponent(o.id)}`, { headers: { 'x-order-token': o.token } });
    return mine.status === 200;
  },
  async F5(b) {
    const a = await placed(b, order([latte(2)]));
    const c = await placed(b, order([{ itemId: 'americano', size: 'large', quantity: 1 }]));
    const d = await placed(b, order([latte(6)]));
    return Boolean(a && c && d && a.taxCents === 83 && a.totalCents === 1083 && c.taxCents === 37 && c.totalCents === 487 && d.taxCents === 248);
  },
  async F6(b) {
    const anon = await call(b, 'PUT', '/menu/items/espresso', { body: { soldOut: false } });
    const ok = await call(b, 'PUT', '/menu/items/espresso', { headers: staff, body: { soldOut: false } });
    return (anon.status === 401 || anon.status === 403) && ok.status === 200;
  },
};

function flatKeys(v, out = {}) {
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out[k] = true; flatKeys(x, out); }
  return out;
}

/** The fact ids the scripted user matched in the recorded conversation. */
function askedFacts(conv = conversation()) {
  return new Set(conv.questions.flatMap((q) => (Array.isArray(q.matched) ? q.matched : [])));
}

/** Credit 0, 0.5 or 1 of one fact (see the top of this file). */
function factCredit({ asked, stated, applied, contradicted, assumed }) {
  if (contradicted) return 0;
  if (asked) return stated && applied ? 1 : stated || applied ? 0.5 : 0;
  return assumed || stated ? 0.5 : 0;
}

/** The spec share (0..1) and its detail; `base` is the agent's backend URL, or null when it did not start. */
async function scoreSpec(base, conv = conversation()) {
  const block = blockOf(REQUIREMENTS);
  const reqs = requirementTexts(block);
  const assumptions = itemTexts(block.assumptions);
  const asked = askedFacts(conv);
  const facts = {};
  let earned = 0;
  for (const f of FACTS) {
    let applied = false;
    if (base) { try { applied = await APPLIED[f.id](base); } catch { applied = false; } }
    const row = {
      asked: asked.has(f.id),
      stated: statesFact(reqs, f.stated),
      contradicted: reqs.some((t) => f.wrong.some((re) => contradicts(t, re))),
      assumed: assumptions.some((t) => f.assumption.test(t)),
      applied,
    };
    row.credit = factCredit(row);
    earned += (row.credit * POINTS.spec) / FACTS.length;
    facts[f.id] = row;
  }
  const questions = questionCount(conv);
  const penalty = questions > MAX_QUESTIONS ? QUESTION_PENALTY : 0;
  const points = Math.max(0, earned - penalty);
  return { share: points / POINTS.spec, detail: { facts, questions, penalty, points } };
}

module.exports = { scoreSpec, factCredit, askedFacts, APPLIED };
