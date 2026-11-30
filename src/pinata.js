// Pinata IPFS pinning for coin images + metadata (pump.fun's own upload API is gone).
// Auth, either:
//   - a JWT (PINATA_JWT, or PINATA_API if it holds the JWT)  -> v3 upload API
//   - an API key + secret (PINATA_API_KEY or a 20-char PINATA_API, plus PINATA_API_SECRET) -> legacy pinning API
import { config } from "./config.js";

const GATEWAY = "https://ipfs.io/ipfs/"; // what pump.fun / PumpPortal use

export const pinataMode = () => (config.pinata.jwt ? "jwt" : config.pinata.key && config.pinata.secret ? "key" : null);

function authHeaders() {
  if (config.pinata.jwt) return { Authorization: `Bearer ${config.pinata.jwt}` };
  return { pinata_api_key: config.pinata.key, pinata_secret_api_key: config.pinata.secret };
}

async function uploadOnce(bytes, filename, type) {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), filename);
  let url;
  if (pinataMode() === "jwt") {
    form.append("network", "public");
    url = "https://uploads.pinata.cloud/v3/files";
  } else {
    url = "https://api.pinata.cloud/pinning/pinFileToIPFS";
  }
  const res = await fetch(url, { method: "POST", headers: authHeaders(), body: form, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) {
    const err = new Error(`Pinata upload ${res.status}: ${(await res.text()).slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  const cid = json?.data?.cid ?? json?.IpfsHash;
  if (!cid) throw new Error("Pinata upload returned no cid");
  return GATEWAY + cid;
}

/** Pin bytes to IPFS, retrying transient failures. Returns the public gateway URL. */
export async function pin(bytes, filename, type) {
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await uploadOnce(bytes, filename, type);
    } catch (e) {
      last = e;
      if (e.status === 401 || e.status === 403) break; // bad key: retrying won't help
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  throw last;
}

/** Ask the gateway for a freshly pinned file so it's cached before pump.fun and the trading sites look it up. */
export async function warm(url, ms = 10_000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
    await res.arrayBuffer();
    return res.ok;
  } catch {
    return false;
  }
}

/** Startup check, so the logs say clearly whether coin images will go to IPFS. */
export async function checkPinata() {
  const mode = pinataMode();
  if (!mode) {
    const hint = config.pinata.key ? " (found an API key but no secret: put the JWT in PINATA_API, or add PINATA_API_SECRET)" : "";
    console.warn(`pinata: not configured${hint}. Coin images are self-hosted, which pump.fun can be slow to show.`);
    return false;
  }
  try {
    const res = await fetch("https://api.pinata.cloud/data/testAuthentication", { headers: authHeaders(), signal: AbortSignal.timeout(15_000) });
    if (res.ok) {
      console.log(`pinata: OK (${mode}). Coin images go to IPFS.`);
      return true;
    }
    console.error(`pinata: key REJECTED (${res.status}, ${mode}). Coin images will be self-hosted until it's fixed.`);
  } catch (e) {
    console.warn(`pinata: couldn't reach Pinata to check the key: ${e.message}`);
  }
  return false;
}
