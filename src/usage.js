import { prisma } from "./db.js";
import { estimateCostPaise } from "./pricing.js";

export async function logUsage({ apiKeyId, provider, model, tokensIn, tokensOut, status, latencyMs }) {
  const costPaise = estimateCostPaise(model, tokensIn, tokensOut);

  // Write the log row and add to the key's running total in one transaction,
  // so the two can never disagree.
  await prisma.$transaction([
    prisma.usageLog.create({
      data: { apiKeyId, provider, model, tokensIn, tokensOut, costPaise, status, latencyMs },
    }),
    prisma.apiKey.update({
      where: { id: apiKeyId },
      data: { spentPaise: { increment: costPaise } },
    }),
  ]);

  return costPaise;
}