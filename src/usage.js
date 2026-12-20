import { prisma } from "./db.js";

export async function logUsage({ apiKeyId, provider, model, tokensIn, tokensOut, costPaise, status, latencyMs }) {
  await prisma.usageLog.create({
    data: { apiKeyId, provider, model, tokensIn, tokensOut, costPaise, status, latencyMs },
  });
}