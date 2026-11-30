// Full launch pipeline for one coin:
//   1. pick/generate the image
//   2. store image + metadata (Pinata IPFS, or self-hosted) so the metadata URI exists before launch
//   3. create a brand-new creator wallet, store its key encrypted
//   4. fund it from the treasury
//   5. build the create tx via PumpPortal (local API), sign with mint + creator keys, simulate, send
import { config } from "./config.js";
import { encrypt } from "./crypto.js";
import * as db from "./db.js";
import { tokenImage } from "./image.js";
import { Keypair, treasury, withTreasuryLock, balance, transfer, lamports, sol, pumpPortalTx, sendSigned } from "./solana.js";

// pump.fun no longer accepts uploads to pump.fun/api/ipfs. Two options:
//  - PINATA_JWT set: pin the image and metadata JSON to IPFS via Pinata (what PumpPortal's docs now use).
//  - otherwise: self-host them from this app (Postgres-backed) at <publicUrl>/img/<ca>.png and /meta/<ca>.json.
function metadataJson({ name, ticker, description, imageUrl, tweetUrl }) {
  return {
    name,
    symbol: ticker,
    description,
    image: imageUrl,
    showName: true,
    createdOn: "https://pump.fun",
    twitter: tweetUrl,
    website: config.siteUrl || `https://x.com/${config.botHandle}`,
  };
}

async function pinataUpload(blob, filename) {
  const form = new FormData();
  form.append("network", "public");
  form.append("file", blob, filename);
  const res = await fetch("https://uploads.pinata.cloud/v3/files", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.pinataJwt}` },
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Pinata upload failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
  const cid = (await res.json())?.data?.cid;
  if (!cid) throw new Error("Pinata upload returned no cid");
  return `https://ipfs.io/ipfs/${cid}`;
}

async function uploadMetadata({ ca, name, ticker, description, image, tweetUrl }) {
  if (config.pinataJwt) {
    try {
      const imageUrl = await pinataUpload(new Blob([image], { type: "image/png" }), `${ticker}.png`);
      const meta = metadataJson({ name, ticker, description, imageUrl, tweetUrl });
      const metadataUri = await pinataUpload(new Blob([JSON.stringify(meta)], { type: "application/json" }), `${ticker}.json`);
      return { metadataUri, imageUrl };
    } catch (e) {
      console.warn(`Pinata failed, self-hosting metadata instead: ${e.message}`);
    }
  }
  const imageUrl = `${config.publicUrl}/img/${ca}.png`;
  const meta = metadataJson({ name, ticker, description, imageUrl, tweetUrl });
  await db.saveAsset(ca, image, meta);
  return { metadataUri: `${config.publicUrl}/meta/${ca}.json`, imageUrl };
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
    const { metadataUri, imageUrl } = await uploadMetadata({ ca, name, ticker, description, image, tweetUrl });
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
