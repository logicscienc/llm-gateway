import { callGroq } from "./providers/groq.js";
import { callMock } from "./providers/mock.js";

// Temporary errors are worth retrying. Caller mistakes (400, 401, 404...) are not.
function isRetryable(err) {
  if (err.name === "AbortError") return true;          // timeout
  if (err.status === undefined) return true;           // network failure
  return err.status === 429 || err.status >= 500;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Returns { result, provider, usedFallback }
export async function callWithFallback({ model, messages, maxTokens }) {
  // Attempt 1 and, if the error is temporary, one retry
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await callGroq({ model, messages, maxTokens });
      return { result, provider: "groq", usedFallback: false };
    } catch (err) {
      console.error(`groq attempt ${attempt} failed: ${err.message}`);

      // Caller's fault: fail fast, do not retry or fall back
      if (!isRetryable(err)) throw err;

      if (attempt === 1) await sleep(500); // short pause before the retry
    }
  }

  // Both attempts failed: use the fallback provider
  const result = await callMock({ messages });
  return { result, provider: "mock", usedFallback: true };
}