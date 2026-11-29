// Launches a token on pump.fun:
//   1. upload image + metadata to pump.fun's IPFS endpoint
//   2. create the token via PumpPortal's Lightning API (signed by the wallet tied to the API key)
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { config } from "./config.js";

async function uploadMetadata({ name, ticker, description, image, tweetUrl }) {
  const form = new FormData();
  form.append("file", new Blob([image], { type: "image/png" }), "token.png");
  form.append("name", name);
  form.append("symbol", ticker);
  form.append("description", description);
  form.append("twitter", tweetUrl);
  form.append("telegram", "");
  form.append("website", config.siteUrl || `https://x.com/${config.botHandle}`);
  form.append("showName", "true");

  const res = await fetch("https://pump.fun/api/ipfs", { method: "POST", body: form });
  if (!res.ok) throw new Error(`IPFS upload failed: ${res.status} ${await res.text()}`);
  const json = await res.json();
  if (!json.metadataUri) throw new Error(`IPFS upload returned no metadataUri: ${JSON.stringify(json)}`);
  return { metadataUri: json.metadataUri, imageUrl: json.metadata?.image || null };
}

export async function launchToken({ name, ticker, description, image, tweetUrl }) {
  const mint = Keypair.generate();
  const ca = mint.publicKey.toBase58();

  if (config.dryRun) {
    console.log(`[dry-run] would launch ${name} ($${ticker}) as ${ca}`);
    return { ca, signature: null, imageUrl: null, dryRun: true };
  }

  const { metadataUri, imageUrl } = await uploadMetadata({ name, ticker, description, image, tweetUrl });

  const res = await fetch(
    `https://pumpportal.fun/api/trade?api-key=${encodeURIComponent(config.pumpPortalApiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "create",
        tokenMetadata: { name, symbol: ticker, uri: metadataUri },
        mint: bs58.encode(mint.secretKey),
        denominatedInSol: "true",
        amount: config.devBuySol,
        slippage: 10,
        priorityFee: config.priorityFeeSol,
        pool: "pump",
      }),
    },
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.signature) {
    throw new Error(`PumpPortal create failed: ${res.status} ${JSON.stringify(json)}`);
  }
  return { ca, signature: json.signature, imageUrl, dryRun: false };
}
