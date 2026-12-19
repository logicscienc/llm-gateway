import express from "express";
import { prisma } from "./db.js";
import { generateKey } from "./keys.js";
import { requireAdmin, requireApiKey } from "./middleware.js";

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
});

// Temporary route to test auth (we'll delete it later)
app.get("/v1/whoami", requireApiKey, (req, res) => {
  res.json({ name: req.apiKey.name, prefix: req.apiKey.keyPrefix });
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Gateway listening on ${port}`));