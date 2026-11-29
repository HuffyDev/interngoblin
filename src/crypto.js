// AES-256-GCM encryption for per-coin creator private keys stored in the database.
// LOSE WALLET_ENCRYPTION_KEY = LOSE ACCESS TO EVERY CREATOR WALLET (and its unclaimed fees). Back it up.
import crypto from "node:crypto";
import { config } from "./config.js";

function key() {
  const hex = config.walletEncryptionKey || "";
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("WALLET_ENCRYPTION_KEY must be 64 hex chars (run: npm run gen-keys)");
  }
  return Buffer.from(hex, "hex");
}

export function encrypt(bytes) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([cipher.update(Buffer.from(bytes)), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), enc.toString("base64")].join(":");
}

export function decrypt(payload) {
  const [v, iv, tag, enc] = payload.split(":");
  if (v !== "v1") throw new Error("unknown ciphertext version");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return new Uint8Array(Buffer.concat([decipher.update(Buffer.from(enc, "base64")), decipher.final()]));
}
