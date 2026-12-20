import express from "express";
import { prisma } from "./db.js";
import { generateKey } from "./keys.js";
import { requireAdmin, requireApiKey } from "./middleware.js";
import { callGroq } from "./providers/groq.js";
import { logUsage } from "./usage.js";

const app = express();
app.use(express.json());

app.get("/health", async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", db: "up" });
  } catch (e) {
    res.status(503).json({ status: "degraded", db: "down" });
  }
});

// Create a virtual key (admin only)
app.post("/admin/keys", requireAdmin, async (req, res) => {
  try {
    const { name, budgetRupees } = req.body || {};
    if (typeof name !== "string" || !name.trim() || !(budgetRupees > 0)) {
      return res.status(400).json({ error: "need name (string) and budgetRupees (> 0)" });
    }

    const { raw, hash, prefix } = generateKey();
    const created = await prisma.apiKey.create({
      data: {
        name: name.trim(),
        keyHash: hash,
        keyPrefix: prefix,
        budgetPaise: BigInt(Math.round(budgetRupees * 100)),
      },
    });

    // The raw key is shown ONLY here. We never store it.
    res.status(201).json({
      id: created.id,
      name: created.name,
      key: raw,
      budgetRupees,
      note: "Save this key now. It cannot be shown again.",
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "internal error" });
  }
});

// Temporary route to test auth (we'll delete it later)
app.get("/v1/whoami", requireApiKey, (req, res) => {
  res.json({ name: req.apiKey.name, prefix: req.apiKey.keyPrefix });
});

// Proxy a chat request to the provider
app.post("/v1/chat", requireApiKey, async (req, res) => {
  const { messages, model, max_tokens } = req.body || {};

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: "messages must be a non-empty array" });
  }

  const started = Date.now();
  try {
    const result = await callGroq({
      model: model || process.env.DEFAULT_MODEL,
      messages,
      maxTokens: max_tokens || 1024,
    });

    const costPaise = await logUsage({
      apiKeyId: req.apiKey.id,
      provider: "groq",
      model: result.model,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      status: "success",
      latencyMs: Date.now() - started,
    });

    res.json({ ...result, costPaise: Number(costPaise) });
  } catch (e) {
    console.error(e.message);
    res.status(502).json({ error: "provider failed" });
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Gateway listening on ${port}`));