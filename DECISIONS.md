# DECISIONS.md

## What I built

An LLM gateway in Node.js (Express, Prisma, PostgreSQL on Neon) deployed on Render. Callers authenticate with gateway-issued virtual keys (`gw_...`) and never see the real Groq key, which lives only in server environment variables. Each key has a rupee budget that the gateway enforces atomically before calling the provider, every request is logged with tokens and estimated cost, and temporary provider failures trigger one retry and then a fallback to a mock provider. An admin endpoint reports spend per key.

I did not start from a boilerplate. I wrote it step by step, using AI as a pair programmer (see AI-LOG.md).

## Moving parts and request lifecycle

Parts: Express server, Postgres (tables `ApiKey` and `UsageLog`), Groq as the primary provider, and a mock provider as fallback.

```
Client
  |  POST /v1/chat  (Authorization: Bearer gw_...)
  v
Gateway (Express)
  1. Auth: SHA-256 hash the key, look it up. Missing/inactive -> 401
  2. Reject any model not in the price table -> 400
  3. Estimate worst-case cost (input chars / 4 + max_tokens) in paise
  4. Reserve budget: one atomic SQL UPDATE that only succeeds
     if spent + reserved <= budget. Otherwise -> 402
  5. Call Groq (15s timeout, real key from env)
       temporary error -> retry once after 0.5s
       still failing   -> fall back to mock provider
       caller error (4xx) -> fail fast
  6. Settle: replace the reservation with the real cost
     (from the provider's token counts). On total failure, release it.
  7. Write a UsageLog row (key, provider, model, tokens, cost, status, latency)
  8. Return the response
```

Trace of one request: the client sends a message with its gateway key. The gateway hashes the key and finds the row, checks the model is one it can price, then reserves a worst-case cost against the key's budget in a single SQL statement. It calls Groq, gets the reply with token counts, computes the real cost from a price table, corrects the reserved amount, logs the row, and returns the content along with the provider, whether fallback was used, and the cost.

## Key decisions

### 1. Budget unit: rupees (paise), not requests or tokens

**Options:** count requests (simple but crude, a 5-token call and a 5,000-token call cost the same), count tokens (accurate but ignores that models have different prices), or track cost in rupees.
**Picked:** cost in integer paise, estimated from the provider's reported token counts and a per-model price table (USD per 1M tokens, converted at a fixed rate of 85).
**Tradeoff accepted:** the exchange rate and prices are hardcoded, so they go stale. I round every request up with `Math.ceil`, so a tiny request costs at least 1 paise and the budget can't be dodged with many small calls. Paise is also coarse for very cheap models. With one more week I would track micro-rupees.

### 2. Budget enforcement by atomic reservation

**Options:** (a) read spent, check, call the provider, add the cost afterwards; (b) lock the key row for the whole request; (c) reserve a worst-case amount first with one conditional SQL UPDATE, then settle to the real cost.
**Picked:** (c). The UPDATE only succeeds if `spent + reserved <= budget`, so the check and the write are one atomic step. I used raw SQL for this because Prisma's normal `update` can't express "only if it fits". I also pinned Prisma 6 because Prisma 7 changed the config setup.
**Tradeoff accepted:** the reservation is conservative. A key with only a few paise left can be rejected even though a short reply would have fit. If the server crashes between reserve and settle, that reservation stays charged. I accepted both because failing closed is safer than overspending.

### 3. Non-streaming responses

**Options:** streaming (better user experience, but the final token count and cost are only known at the end, which complicates reservation and logging) or non-streaming.
**Picked:** non-streaming. The provider's `usage` field gives exact token counts, so cost accounting is simple and correct.
**Tradeoff accepted:** callers wait for the full reply, and long answers feel slow.

### 4. Synchronous logging

**Options:** write the log row before responding (sync), or respond first and write in the background (async), or push to a queue.
**Picked:** sync. I `await` the write, so I never return a result I failed to record.
**Tradeoff accepted:** a few milliseconds of extra latency per request, and a database problem at log time can make an otherwise successful call return an error. Async would be faster but can silently lose records on a crash.

### 5. Virtual keys stored as SHA-256 hashes

**Options:** store raw keys, hash with bcrypt, or hash with SHA-256.
**Picked:** SHA-256 of a 192-bit random key. The raw key is shown once at creation and never stored.
**Why not bcrypt:** bcrypt is for guessable passwords and uses a random salt, so I couldn't look a key up by its hash on every request. These keys are long and random, so a fast hash is safe.
**Tradeoff accepted:** if an attacker gets the database, they can't use the hashes as keys, but I have no key rotation or expiry yet.

### 6. Model allowlist

**Options:** pass any model name through to the provider, or only allow models in my price table.
**Picked:** allowlist. A model not in the price table is rejected with 400 before any budget or provider work.
**Why:** an unpriced model would be costed at zero, so a caller could pick it and bypass the budget entirely. I found this hole while reviewing my own "where it breaks" list and fixed it instead of only documenting it.
**Tradeoff accepted:** the list is hardcoded, so adding a model means editing the price table and redeploying.

## Why enforce budgets at the gateway instead of trusting callers

A caller can't police its own spending reliably. A bug (an infinite retry loop), a leaked key, or a careless script can burn money in minutes, and the caller has no incentive or ability to notice in time. The gateway is the only place that sees every request for every key and holds the real provider credential, so it is the only place that can actually stop spending. Callers also never hold the provider key, so they have no way around the gateway. Enforcement has to sit where the money leaves, not where it's requested.

## Concurrency: two requests on a nearly exhausted key

Handled. The naive flow (read spent, compare to budget, call provider, add cost) has a race: two requests both read the same `spent`, both pass, and the key overspends. I avoid it by reserving budget with one conditional SQL statement:

    UPDATE "ApiKey" SET "spentPaise" = "spentPaise" + :reserved
    WHERE id = :id AND active = true AND "spentPaise" + :reserved <= "budgetPaise"

Postgres locks the row while the statement runs, so simultaneous requests are processed one after the other, and the second one sees the first one's update. If zero rows are updated, the request is rejected with 402. After the provider replies, I adjust the reservation to the real cost, or release it fully if the provider failed.

What I knowingly did not handle:
- If the server crashes between reserve and settle, that reservation stays charged (a small leak that fails closed).
- Settlement uses a separate write, so the final cost correction is not in the same transaction as the reserve.

**Test I ran:** I created a key with a 10 paise budget on the deployed service and sent 10 near-simultaneous requests (separate PowerShell jobs). Result: 5 returned 200 and 5 returned 402. Afterwards `/usage` showed `spentPaise = 5` against a budget of 10, equal to the summed cost of the 5 successful calls, so the key never overspent.

The test is supporting evidence, not proof. The requests arrive within a short window, not the same millisecond, and it is a small test, not a real load test. The guarantee itself comes from the single atomic SQL statement. The result also shows the cost of my conservative reservation: 5 requests were rejected even though 5 paise remained once the others had settled. I accepted that because failing closed is safer than overspending.

## Fallback policy

1. Temporary errors (timeout, network failure, HTTP 429 or 5xx): retry the same provider once after 0.5 seconds.
2. If it still fails: fall back to a mock provider that returns a clearly labelled canned reply (`provider: mock`, `usedFallback: true`) and costs nothing.
3. Caller errors (400, 401, 404 and similar): fail fast. Retrying a bad request wastes time, and falling back would hide a real bug.

**Why:** one retry handles brief blips cheaply. A second provider protects availability, but a hidden quality change is dangerous, so the response says plainly that it used the fallback and the log records `status: fallback`. The mock is not charged, because the caller didn't get what they paid for.

**Tradeoff:** the mock is only a demo of the mechanism. In production the fallback would be a second real provider, and I'd consider failing fast with a clear error for callers who prefer no answer over a degraded one.

## What I deliberately did NOT build

- **Streaming.** It complicates cost reservation and logging, since final token counts only arrive at the end.
- **Caching, routing and local models (all stretch goals).** I wanted the core solid first.
- **A frontend.** The brief said UI isn't scored. `GET /usage` covers viewing spend.
- **Automated tests.** I tested by hand (auth, budget block, fallback via a simulated outage, model rejection, one parallel run). This was a deliberate cut for time.
- **Key management beyond creation.** There is an `active` flag, but no endpoint to revoke, rotate or expire keys.
- **A real second provider.** Fallback goes to a mock that only demonstrates the mechanism.
- **Per-key rate limits, request size limits, and multi-tenant admin auth.** Admin access is one shared secret.
- **A dependency audit.** `npm install` reports 4 high-severity vulnerabilities that I did not address.
- **Crash recovery for reservations**, and live exchange rates or prices (both are hardcoded).

## The decision I'm least confident about: worst-case reservation

**For it:** reserving the worst case (input estimate plus the full `max_tokens`) before the call means a key can never overspend, even with many concurrent requests. It is simple, atomic, and fails closed.

**Against it:** it over-blocks. In my parallel test, 5 of 10 requests got 402 even though 5 paise remained at the end. A caller who sets a large `max_tokens` can be rejected while holding plenty of real budget. The input estimate (characters / 4) is also rough. Reasoning models spend hidden output tokens, so real cost is hard to predict. An alternative is to check "spent < budget" and allow a small, bounded overshoot, which is friendlier but weaker.

**Where I landed:** blocking is worse for usability but cheaper than overspending, so I kept it. I'd revisit it if real users complained about false 402s.

## Where it breaks, and what I'd do with one more week

Known weaknesses:
- **Failure after a successful provider call.** If settling or logging throws after Groq has answered, my catch block releases the whole reservation and returns 502, so the provider work goes unrecorded.
- **Crash between reserve and settle** leaves that reservation charged.
- **Paise is too coarse**, and the 85 INR/USD rate and prices will go stale.
- **Single free-tier instance** that sleeps, with no queue, health-based failover or circuit breaker. A 429 gets one retry, which often fails too.
- **Sync logging** means a database hiccup can fail a good request.

With one more week:
1. Load the price table and allowed models from config or a database instead of hardcoding them.
2. Track cost in micro-rupees.
3. Make settle and log one transaction, and add a reconciliation job for stuck reservations.
4. A second real provider with a circuit breaker.
5. Key revoke and rotate endpoints, rate limits, and automated tests (especially the concurrency test).
6. Move logging to a queue, and measure the latency tradeoff.