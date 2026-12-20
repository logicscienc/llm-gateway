import { prisma } from "./db.js";

// Atomically reserve `amount` paise on a key.
// Returns true if it fit under the budget, false if not.
export async function reserveBudget(apiKeyId, amount) {
  const rows = await prisma.$executeRaw`
    UPDATE "ApiKey"
    SET "spentPaise" = "spentPaise" + ${amount}
    WHERE id = ${apiKeyId}
      AND active = true
      AND "spentPaise" + ${amount} <= "budgetPaise"
  `;
  return rows === 1;
}

// Give back the difference once we know the real cost.
// Positive delta = reserve more, negative = release the unused part.
export async function adjustBudget(apiKeyId, delta) {
  if (delta === 0n) return;
  await prisma.$executeRaw`
    UPDATE "ApiKey"
    SET "spentPaise" = "spentPaise" + ${delta}
    WHERE id = ${apiKeyId}
  `;
}