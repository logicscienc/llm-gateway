import crypto from "crypto";
import { prisma } from "./db.js";
import { hashKey } from "./keys.js";

// Protects admin routes with the ADMIN_SECRET
export function requireAdmin(req, res, next) {
  const given = req.header("x-admin-secret") || "";
  const expected = process.env.ADMIN_SECRET || "";
  // Hash both so the buffers are equal length, then compare in constant time
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  if (!expected || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "unauthorized" });
  }
  next();
}

// Authenticates callers using their gateway key
export async function requireApiKey(req, res, next) {
  const header = req.header("authorization") || "";
  const raw = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!raw) {
    return res.status(401).json({ error: "missing API key" });
  }

  const key = await prisma.apiKey.findUnique({ where: { keyHash: hashKey(raw) } });
  if (!key || !key.active) {
    return res.status(401).json({ error: "invalid or revoked API key" });
  }

  req.apiKey = key; // later steps use this for budget + logging
  next();
}