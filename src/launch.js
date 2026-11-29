// Full launch pipeline for one coin:
//   1. pick/generate the image
//   2. upload image + metadata to pump.fun IPFS (image is bound to the metadata URI before launch)
//   3. create a brand-new creator wallet, store its key encrypted
//   4. fund it from the treasury
//   5. build the create tx via PumpPortal (local API), sign with mint + creator keys, simulate, send
import { config } from "./config.js";
import { encrypt } from "./crypto.js";
import * as db from "./db.js";
import { tokenImage } from "./image.js";
import { Keypair, treasury, withTreasuryLock, balance, transfer, lamports, sol, pumpPortalTx, sendSigned } from "./solana.js";

async function uploadMetadata({ name, ticker, description, image, tweetUrl }) {
  const form = new FormData();
  form.append("file", new Blob([image], { type: "image/png" }), `${ticker}.png`);
  form.append("name", name);
  form.append("symbol", ticker);
  form.append("description", description);
  form.append("twitter", tweetUrl);
  form.append("telegram", "");
  form.append("website", config.siteUrl || `https://x.com/${config.botHandle}`);
  form.append("showName", "true");

  const res = await fetch("https://pump.fun/api/ipfs", { method: "POST", body: form, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`IPFS upload failed: ${res.status} ${await res.text()}`);
  const json = await res.json();
  if (!json.metadataUri) throw new Error(`IPFS upload returned no metadataUri: ${JSON.stringify(json)}`);
  return { metadataUri: json.metadataUri, imageUrl: json.metadata?.image ?? null };
}

export async function launchToken({ name, ticker, description, imagePrompt, photoUrl, tweetId, tweetUrl, requester }) {
  const { image, source } = await tokenImage({ photoUrl, imagePrompt, ticker, name });
  const mint = Keypair.generate();
  const creator = Keypair.generate();
  const ca = mint.publicKey.toBase58();

  if (config.dryRun) {
    console.log(`[dry-run] would launch ${name} ($${ticker}) mint=${ca} creator=${creator.publicKey.toBase58()} image=${source}`);
    return { ca, image, imageSource: source, dryRun: true };
  }

  // Persist the creator key BEFORE any SOL moves, so funds are always recoverable.
  const id = await db.insertLaunch({
    ca,
    name,
    ticker,
    description,
    tweetId,
    tweetUrl,
    requesterId: requester.id,
    requesterUsername: requester.username,
    creatorPubkey: creator.publicKey.toBase58(),
    creatorSecretEnc: encrypt(creator.secretKey),
  });

  try {
    const { metadataUri, imageUrl } = await uploadMetadata({ name, ticker, description, image, tweetUrl });
    await db.updateLaunch(id, { metadata_uri: metadataUri, image_url: imageUrl });

    const fund = lamports(config.launchFundSol);
    const fundSig = await withTreasuryLock(async () => {
      const bal = await balance(treasury().publicKey);
      if (bal < BigInt(fund) + 1_000_000n) {
        const e = new Error(`treasury low: ${sol(bal)} SOL`);
        e.code = "TREASURY_LOW";
        throw e;
      }
      return transfer(treasury(), creator.publicKey, fund, "fund creator");
    });
    await db.updateLaunch(id, { status: "funded", fund_sig: fundSig });

    const tx = await pumpPortalTx({
      publicKey: creator.publicKey.toBase58(),
      action: "create",
      tokenMetadata: { name, symbol: ticker, uri: metadataUri },
      mint: ca,
      denominatedInSol: "true",
      amount: 0, // no dev buy: treasury SOL is never used to buy tokens
      slippage: 10,
      priorityFee: config.priorityFeeSol,
      pool: "pump",
    });
    tx.sign([mint, creator]);
    const createSig = await sendSigned(tx, "create token");

    await db.updateLaunch(id, { status: "launched", create_sig: createSig });
    console.log(`launched $${ticker} ${ca} creator=${creator.publicKey.toBase58()} sig=${createSig}`);
    return { ca, image, imageSource: source, imageUrl, signature: createSig, dryRun: false };
  } catch (err) {
    // Funded-but-failed wallets get their SOL swept back by the fee job.
    await db.updateLaunch(id, { status: "failed", error: String(err.message).slice(0, 1000) });
    throw err;
  }
}
