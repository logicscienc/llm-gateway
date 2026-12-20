// Prices in USD per 1 million tokens, from Groq's published pricing page.
const USD_TO_INR = 85; // hardcoded on purpose, see DECISIONS.md

const PRICES_USD_PER_M = {
  "openai/gpt-oss-20b":  { in: 0.17, out: 0.36 },
  "openai/gpt-oss-120b": { in: 0.33, out: 0.71 },
};

export function estimateCostPaise(model, tokensIn, tokensOut) {
  const p = PRICES_USD_PER_M[model];
  if (!p) return 0n; // unknown model: we'll decide how to handle this later
  const usd = (tokensIn * p.in + tokensOut * p.out) / 1_000_000;
  return BigInt(Math.ceil(usd * USD_TO_INR * 100));
}


// Worst-case cost: assume every input token and the full max_tokens are used.
export function worstCaseCostPaise(model, tokensInEstimate, maxTokens) {
  return estimateCostPaise(model, tokensInEstimate, maxTokens);
}

export function isPricedModel(model) {
  return Object.prototype.hasOwnProperty.call(PRICES_USD_PER_M, model);
}