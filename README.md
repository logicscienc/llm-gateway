# LLM Gateway

A small HTTP service that sits between callers and an LLM provider (Groq). It adds virtual API keys, per-key budgets, usage and spend logging, and retry/fallback.

**Live URL:** https://llm-gateway-85uj.onrender.com

> The service runs on a free tier and sleeps when idle. The first request can take about 30 seconds. Open `/health` first to wake it up.

## Try it

A demo gateway key is provided in the submission email. Replace `YOUR_GATEWAY_KEY` below with it.

```bash
curl -X POST https://llm-gateway-85uj.onrender.com/v1/chat \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_GATEWAY_KEY" \
  -d '{"messages":[{"role":"user","content":"Say hello in one sentence"}]}'
```

Example response:

```json
{
  "content": "Hello! How can I assist you today?",
  "tokensIn": 76,
  "tokensOut": 108,
  "model": "openai/gpt-oss-20b",
  "provider": "groq",
  "usedFallback": false,
  "costPaise": 1
}
```

The demo key has a deliberately small budget, so after a number of calls you will see the gateway block it with `402 budget exceeded`. That is the budget enforcement working.

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | none | Service and database status |
| POST | `/v1/chat` | `Authorization: Bearer gw_...` | Proxy a chat request to the provider |
| POST | `/admin/keys` | `x-admin-secret` header | Create a virtual key with a budget |
| GET | `/usage?keyId=...` | `x-admin-secret` header | Budget, spend, and per-model breakdown for a key |

### POST /v1/chat

Body:

```json
{
  "messages": [{ "role": "user", "content": "..." }],
  "model": "optional, defaults to the server's DEFAULT_MODEL",
  "max_tokens": 1024
}
```

Status codes:

| Code | Meaning |
|---|---|
| 200 | Success. `usedFallback: true` means the mock fallback answered. |
| 400 | Bad request (for example, empty `messages`) |
| 401 | Missing, invalid, or revoked gateway key |
| 402 | Key is over budget |
| 502 | Provider failed and no fallback was possible |

### Admin examples

Create a key (admin secret required, budget in rupees):

```bash
curl -X POST https://llm-gateway-85uj.onrender.com/admin/keys \
  -H "Content-Type: application/json" \
  -H "x-admin-secret: ADMIN_SECRET" \
  -d '{"name":"my-app","budgetRupees":5}'
```

The raw key is returned once and only its SHA-256 hash is stored.

Check spend (uses the key's `id` from the create response, since raw keys are never stored):

```bash
curl "https://llm-gateway-85uj.onrender.com/usage?keyId=KEY_ID" \
  -H "x-admin-secret: ADMIN_SECRET"
```

## How it works (short version)

1. The caller sends a gateway key. The gateway hashes it and looks it up.
2. The gateway atomically reserves a worst-case cost against the key's budget (one SQL statement). If it doesn't fit, it returns 402.
3. It calls Groq with the real provider key, which never leaves the server. On a temporary error it retries once, then falls back to a mock provider.
4. It replaces the reservation with the real cost, writes a usage log row, and returns the response.

See [DECISIONS.md](./DECISIONS.md) for the design reasoning and [AI-LOG.md](./AI-LOG.md) for how AI was used.

## Stack

Node.js, Express 5, PostgreSQL (Neon), Prisma 6, deployed on Render.

## Run locally

```bash
git clone https://github.com/logicscienc/llm-gateway.git
cd llm-gateway
npm install
```

Create a `.env` file (never commit it):

```
DATABASE_URL="postgresql://...pooled connection string..."
DIRECT_URL="postgresql://...direct connection string..."
PROVIDER_API_KEY="your Groq key"
ADMIN_SECRET="a long random string"
DEFAULT_MODEL="openai/gpt-oss-20b"
```

Then:

```bash
npx prisma migrate deploy
npm run dev
```

Optional: set `FORCE_PROVIDER_FAIL=true` to simulate a provider outage and see the fallback path.

## Configuration

All secrets come from environment variables. Nothing sensitive is in the repo.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Neon pooled connection string (used by the app) |
| `DIRECT_URL` | Neon direct connection string (used by migrations) |
| `PROVIDER_API_KEY` | Real Groq key, server-side only |
| `ADMIN_SECRET` | Protects `/admin/keys` and `/usage` |
| `DEFAULT_MODEL` | Model used when the caller doesn't specify one |
| `FORCE_PROVIDER_FAIL` | Testing only: simulate a provider outage |
