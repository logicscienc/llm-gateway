# AI-LOG.md

## Tools and models used

I used Claude (Anthropic) in the claude.ai chat as a pair programmer for the whole project. I used it to:

- Plan the stack and the build order (Express, Prisma, Neon, Groq, Render).
- Generate most of the code, which I pasted into files and ran one step at a time.
- Explain each piece before I moved on (what it does and why it exists).
- Debug errors by pasting terminal output and PowerShell output back into the chat.
- Draft the README, DECISIONS.md and this file, which I then edited.

[EDIT: add any other tools you used, such as Copilot, ChatGPT or Stack Overflow. If you used none, leave this as is.]

I did not use an AI coding agent that edits the repo directly. Every change went through me, and I ran it locally before committing.

Honest summary: AI generated most of the code. I can explain it, and the sections below show how I checked it.

## One place the AI was wrong or misleading

**Wrong prices.** When we built the cost estimator, the AI wrote a price table for the Groq models from memory (`gpt-oss-20b` at $0.10 input / $0.50 output per 1M tokens, `gpt-oss-120b` at $0.15 / $0.75). It did say to verify them. I opened Groq's official models and pricing page and the real numbers were different: $0.17 / $0.36 for 20b and $0.33 / $0.71 for 120b. I pasted the page into the chat and the table was corrected. The lesson is that anything that sounds like a fact (prices, model names, limits) has to be checked against the provider's own page.

Other smaller mistakes I caught along the way:

- **Retired default model.** The AI's first code used `llama-3.1-8b-instant`. Groq returned `model_not_found` for my key. I called Groq's `/models` endpoint to see what my key could actually use, picked `openai/gpt-oss-20b`, and moved the model name into a `DEFAULT_MODEL` environment variable.
- **Wrong reservation estimate.** During the budget test the AI said the worst-case reservation was about 1 paise. When my test results didn't match, it redid the arithmetic and corrected it to about 4 paise (3.16 rounded up). My test had also used the wrong key, so I had two problems at once. I found that by checking the key's `budgetPaise` in the Neon dashboard (it was 5000, not 5).
- **Duplicate import.** When adding the model allowlist, the instruction said to add an import line instead of replacing the old one. The server crashed with `Identifier 'estimateCostPaise' has already been declared`. I read the error, found two imports from the same file, and removed one.

## One place I overrode the AI's suggestion

**Stack choice.** The AI first suggested TypeScript with Fastify and plain SQL through `pg`. I chose JavaScript with Express, and PostgreSQL through Prisma on Neon, because I already work in Node and Express and I wanted to spend my time on the gateway logic, not on learning a new framework. The AI adapted to my choice.

The tradeoff showed up later. Prisma's normal `update` can't express "increase spent only if it still fits under the budget", so for the budget reservation I had to use raw SQL (`$executeRaw`) anyway. I now understand why that one statement has to be raw SQL.

[EDIT: if there was another time you disagreed with a suggestion and chose differently, add it here in your own words. A real example from your memory is better than the one above.]

## How I stayed in control of code I didn't type

**Secrets.**
- `.env` is in `.gitignore` before the first commit, and I ran `git status` before each commit to confirm it was not listed.
- The real Groq key exists only in `.env` locally and in Render's environment variables. It is never sent to callers or committed.
- Callers only get gateway keys (`gw_...`). I checked this by mixing up the two key types early on: sending a `gsk_` provider key to the gateway was rejected as invalid, which is the behaviour I want.
- Production uses a different admin secret from my local one. I pasted a local admin secret and some test gateway keys into the AI chat while debugging, so I treated those as burned and made fresh ones. The reviewer key given to the reviewers is a separate key with a small budget, and it is not written in the repo.

**Budget logic.** I didn't accept it until I could explain it and had tested it:
- I made a key with a tiny budget and called it until it returned `402 budget exceeded`.
- I checked the database after calls: `spentPaise` on the key matched the sum of `UsageLog` rows.
- I ran 10 near-simultaneous requests against a 10 paise key on the deployed service. 5 succeeded, 5 got 402, and `/usage` showed `spentPaise = 5`, so it never went over budget.
- I traced the single `UPDATE ... WHERE spent + reserved <= budget` statement and can explain why two concurrent requests can't both pass it.

**Provider call.** I checked the parts that matter: the 15 second timeout, which errors are retried (timeouts, network failures, 429, 5xx) and which fail fast (4xx), and that the provider's raw error text isn't returned to callers. I tested fallback by adding a `FORCE_PROVIDER_FAIL` switch that simulates an outage, then confirmed the mock reply came back with `usedFallback: true` and cost 0. I also found and fixed a budget bypass by asking what happens with a model that isn't in the price table: it would be costed at zero, so I added an allowlist and tested that an unsupported model gets a 400.

**Reading before running.** I asked for an explanation of each step before running it, committed in small steps so I could roll back, and read the server logs when something failed instead of guessing.

## Something I learned from scratch

**Tokens and cost accounting.** Before this I had not worked with LLM billing. I learned that providers charge per token, that the response includes a `usage` field with input and output tokens, that reasoning models spend hidden output tokens (a reply of "Hello, world!" used 68 output tokens), and that cost is tokens times a per-million price, converted to rupees. I stored money as integer paise to avoid floating point errors.

**Atomic budget reservation.** I learned why "check then update" is a race condition and how a single conditional SQL statement avoids it.

I also picked up several practical things the first time: the difference between Neon's pooled and direct connection strings and why Prisma migrations need the direct one, running `prisma generate` on a host through `postinstall`, setting secrets as environment variables on Render, and the PowerShell habits that differ from bash (`curl` is an alias, variables live only in one window, `Invoke-RestMethod` shows 4xx responses as red errors).

**How I got up to speed.** I asked the AI to explain each step in plain language before I ran it, I checked facts against official sources (Groq's pricing page and its models endpoint, Render's build logs), and I tested each feature with a failing case as well as a working case before moving on.