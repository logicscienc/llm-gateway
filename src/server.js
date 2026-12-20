import express from "express";
import { prisma } from "./db.js";
import { generateKey } from "./keys.js";
import { requireAdmin, requireApiKey } from "./middleware.js";
import { callWithFallback } from "./gateway.js";
import { logUsage } from "./usage.js";
import { reserveBudget, adjustBudget } from "./budget.js";
import { estimateCostPaise, worstCaseCostPaise,  isPricedModel } from "./pricing.js";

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

// Proxy a chat request to the provider
app.post("/v1/chat", requireApiKey, async (req, res) => {
  const { messages, model, max_tokens } = req.body || {};

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: "messages must be a non-empty array" });
  }

  const useModel = model || process.env.DEFAULT_MODEL;
    if (!isPricedModel(useModel)) {
    return res.status(400).json({ error: "model not supported" });
  }
  const maxTokens = max_tokens || 1024;

  // Rough input size: ~4 characters per token
  const inputChars = JSON.stringify(messages).length;
  const tokensInEstimate = Math.ceil(inputChars / 4);
  const reserved = worstCaseCostPaise(useModel, tokensInEstimate, maxTokens);

  // 1. Reserve atomically. If it doesn't fit, block.
  const ok = await reserveBudget(req.apiKey.id, reserved);
  if (!ok) {
    return res.status(402).json({ error: "budget exceeded" });
  }

  const started = Date.now();
  try {
    // 2. Call the provider
      const { result, provider, usedFallback } = await callWithFallback({
      model: useModel,
      messages,
      maxTokens,
    });

    // 3. Settle: swap the reservation for the real cost
    const actual = estimateCostPaise(result.model, result.tokensIn, result.tokensOut);
    await adjustBudget(req.apiKey.id, actual - reserved);

    await logUsage({
      apiKeyId: req.apiKey.id,
      provider,
      model: result.model,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      costPaise: actual,
            status: usedFallback ? "fallback" : "success",
      latencyMs: Date.now() - started,
    });

       res.json({ ...result, provider, usedFallback, costPaise: Number(actual) });
  } catch (e) {
    // 4. Provider failed: give the whole reservation back
    console.error(e.message);
    await adjustBudget(req.apiKey.id, -reserved);
    res.status(502).json({ error: "provider failed" });
  }
});

// Admin: how much has a key spent?
app.get("/usage", requireAdmin, async (req, res) => {
  try {
    const { keyId } = req.query;
    if (!keyId) {
      return res.status(400).json({ error: "keyId query param required" });
    }

    const key = await prisma.apiKey.findUnique({ where: { id: String(keyId) } });
    if (!key) {
      return res.status(404).json({ error: "key not found" });
    }

    // Per-model breakdown from the log table
    const byModel = await prisma.usageLog.groupBy({
      by: ["provider", "model", "status"],
      where: { apiKeyId: key.id },
      _count: { _all: true },
      _sum: { tokensIn: true, tokensOut: true, costPaise: true },
    });

    res.json({
      id: key.id,
      name: key.name,
      budgetPaise: Number(key.budgetPaise),
      spentPaise: Number(key.spentPaise),
      remainingPaise: Number(key.budgetPaise - key.spentPaise),
      breakdown: byModel.map((r) => ({
        provider: r.provider,
        model: r.model,
        status: r.status,
        requests: r._count._all,
        tokensIn: r._sum.tokensIn,
        tokensOut: r._sum.tokensOut,
        costPaise: Number(r._sum.costPaise),
      })),
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "internal error" });
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Gateway listening on ${port}`));