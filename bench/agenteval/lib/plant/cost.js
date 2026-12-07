// SPDX-License-Identifier: Apache-2.0
'use strict';

// The real cost of one generator call, in credits, from the Bedrock usage the metered wrapper wrote
// (agenteval/python/strands-evals-metered): tokens priced at the pinned list price of the model
// (physical/strands/plant_strands/bedrock_models.json, USD per million tokens) and USD_PER_CREDIT.
// shortcut: cache tokens are priced as input tokens (the generator sets no prompt cache); USD_PER_CREDIT is Kiro's published
// overage rate, not a measured bench figure. Replace both when a metered run says otherwise.

const PRICES = require('../../../physical/strands/plant_strands/bedrock_models.json').models;

const USD_PER_CREDIT = 0.04;
/** The tokens one case is estimated at before any call is measured: the context file and instructions in, one request out. */
const EXPECTED_TOKENS = Object.freeze({ inputTokens: 6000, outputTokens: 800 });

const round = (n) => Math.round(n * 10000) / 10000;

/** Credits of `usage` ({inputTokens, outputTokens, cacheRead?, cacheWrite?}) on `model`; null with no usage or no price for the model. */
function creditsOfUsage(usage, model) {
  const price = PRICES[model];
  if (!usage || !price) return null;
  const input = (usage.inputTokens ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  const usd = (input * price.inputUsdPerMTok + (usage.outputTokens ?? 0) * price.outputUsdPerMTok) / 1e6;
  return round(usd / USD_PER_CREDIT);
}

/** The estimated credits of one case on `model` (EXPECTED_TOKENS), or null when the model has no price. */
const expectedCallCredits = (model) => creditsOfUsage(EXPECTED_TOKENS, model);

module.exports = { creditsOfUsage, expectedCallCredits, USD_PER_CREDIT, EXPECTED_TOKENS };
