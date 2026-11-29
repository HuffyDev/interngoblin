// Keeps the last few hundred console lines in memory so they can be read from GET /api/logs.
// Import this FIRST (before anything logs). Lines are redacted for anything key-shaped.
import crypto from "node:crypto";
import util from "node:util";

const MAX_LINES = 500;
const MAX_LINE_CHARS = 2000;
const lines = [];

const REDACTIONS = [
  [/\b[1-9A-HJ-NP-Za-km-z]{80,90}\b/g, "[redacted-base58]"], // 64-byte base58 (secret keys; also tx signatures)
  [/\b[0-9a-fA-F]{64,}\b/g, "[redacted-hex]"], // encryption keys
  [/(bearer\s+)[\w.\-~+/=]+/gi, "$1[redacted]"],
  [/\bsk-[\w-]{10,}/g, "[redacted]"],
  [/(refresh_?token["'=:\s]+)[\w.\-~+/=]+/gi, "$1[redacted]"],
  [/(set-cookie['"]?\s*:\s*)\[[\s\S]*?\]/gi, "$1[redacted]"],
];

function redact(s) {
  for (const [re, rep] of REDACTIONS) s = s.replace(re, rep);
  return s;
}

for (const level of ["log", "info", "warn", "error"]) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    original(...args);
    try {
      const msg = redact(util.format(...args)).slice(0, MAX_LINE_CHARS);
      lines.push(`${new Date().toISOString()} ${level === "log" ? "info" : level}: ${msg}`);
      if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
    } catch {
      /* never let logging break the app */
    }
  };
}

export const recentLogs = () => lines.join("\n");

/** Key for GET /api/logs, derived from SESSION_SECRET so no extra secret is needed. Null = endpoint disabled. */
export function logsKey() {
  const base = process.env.SESSION_SECRET;
  if (!base) return null;
  return crypto.createHmac("sha256", base).update("interngoblin-logs-v1").digest("hex").slice(0, 32);
}

export function logsKeyMatches(given) {
  const key = logsKey();
  if (!key || typeof given !== "string" || given.length !== key.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key));
}
