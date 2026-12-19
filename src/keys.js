import crypto from "crypto";

export function hashKey(raw) {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

export function generateKey() {
  const raw = "gw_" + crypto.randomBytes(24).toString("hex");
  return { raw, hash: hashKey(raw), prefix: raw.slice(0, 8) };
}