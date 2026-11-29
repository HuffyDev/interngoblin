// Fee loop: every FEE_SWEEP_INTERVAL_MINUTES
//   1. for each creator wallet: claim pump.fun / PumpSwap creator fees (if worth it) and forward
//      EXACTLY the claimed amount to the dedicated BUYBACK wallet
//   2. sweep the creator wallet's leftover launch funding back to the treasury
//   3. the buyback wallet spends its balance buying the main token (optional: burn)
//
// Money separation (strict):
//   - TREASURY: your deposit. Only ever spent on funding launches. Never spent on buybacks.
//   - BUYBACK WALLET: receives only claimed creator fees. Only ever spends on buying the main token.
import { createBurnCheckedInstruction } from "@solana/spl-token";
import { TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { config } from "./config.js";
import { encrypt, decrypt } from "./crypto.js";
import * as db from "./db.js";
import {
  connection, Keypair, PublicKey, treasury, balance, transfer,
  pumpPortalTx, sendSigned, lamports, sol, TRANSFER_FEE_LAMPORTS,
} from "./solana.js";

const PUMP_PROGRAM = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
const PUMP_AMM_PROGRAM = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const RENT_EXEMPT_0 = 890_880n;
const FORCE_CHECK_MS = 24 * 60 * 60 * 1000;

const lastForcedCheck = new Map(); // pubkey -> ms

/** Cheap on-chain estimate of claimable creator fees (bonding curve vault + PumpSwap vault). */
async function estimateClaimable(creator) {
  const [curveVault] = PublicKey.findProgramAddressSync([Buffer.from("creator-vault"), creator.toBuffer()], PUMP_PROGRAM);
  const [ammAuthority] = PublicKey.findProgramAddressSync([Buffer.from("creator_vault"), creator.toBuffer()], PUMP_AMM_PROGRAM);
  const [ammVault] = PublicKey.findProgramAddressSync(
    [ammAuthority.toBuffer(), TOKEN_PROGRAM.toBuffer(), WSOL.toBuffer()],
    ATA_PROGRAM,
  );
  const [curveInfo, ammInfo] = await connection.getMultipleAccountsInfo([curveVault, ammVault]);
  let total = 0n;
  if (curveInfo) total += BigInt(curveInfo.lamports) > RENT_EXEMPT_0 ? BigInt(curveInfo.lamports) - RENT_EXEMPT_0 : 0n;
  if (ammInfo && ammInfo.data.length >= 72) total += ammInfo.data.readBigUInt64LE(64); // SPL token amount
  return total;
}

/**
 * Claim creator fees for `kp` if the claim nets at least MIN_CLAIM_SOL.
 * The claim tx is simulated first and only sent if the simulated SOL gain clears the bar,
 * so a wrong estimate never wastes SOL. Returns net lamports gained (0n if nothing claimed).
 */
async function claimFees(kp) {
  const pk = kp.publicKey;
  const estimate = await estimateClaimable(pk).catch(() => 0n);
  const forceDue = Date.now() - (lastForcedCheck.get(pk.toBase58()) ?? 0) > FORCE_CHECK_MS;
  if (estimate < BigInt(lamports(config.minClaimSol)) && !forceDue) return { gained: 0n };
  if (forceDue) lastForcedCheck.set(pk.toBase58(), Date.now());

  const before = await balance(pk);
  if (before < 20_000n) return { gained: 0n }; // can't pay the tx fee

  const tx = await pumpPortalTx({ publicKey: pk.toBase58(), action: "collectCreatorFee", priorityFee: 0.000001, pool: "pump" });
  tx.sign([kp]);

  const sim = await connection.simulateTransaction(tx, {
    sigVerify: true,
    commitment: "confirmed",
    accounts: { encoding: "base64", addresses: [pk.toBase58()] },
  });
  if (sim.value.err) return { gained: 0n }; // nothing to claim usually shows up as an error here
  const simAfter = BigInt(sim.value.accounts?.[0]?.lamports ?? 0);
  if (simAfter - before < BigInt(lamports(config.minClaimSol))) return { gained: 0n };

  const sig = await sendSigned(tx, "collect creator fee");
  const after = await balance(pk);
  const gained = after > before ? after - before : 0n;
  console.log(`claimed ${sol(gained)} SOL fees for ${pk.toBase58()} (${sig})`);
  return { gained, sig };
}

// Dedicated buyback wallet: generated once, key stored encrypted in the DB.
let _buybackWallet;
export async function buybackWallet() {
  if (_buybackWallet) return _buybackWallet;
  let enc = await db.kvGet("buyback_wallet_enc");
  if (!enc) {
    const kp = Keypair.generate();
    await db.q("INSERT INTO kv(key,value) VALUES('buyback_wallet_enc',$1) ON CONFLICT DO NOTHING", [encrypt(kp.secretKey)]);
    enc = await db.kvGet("buyback_wallet_enc"); // re-read in case another process created it first
  }
  _buybackWallet = Keypair.fromSecretKey(decrypt(enc));
  return _buybackWallet;
}

async function forwardFees(kp, gained) {
  const bb = await buybackWallet();
  return transfer(kp, bb.publicKey, gained, "fees to buyback wallet");
}

async function sweepToTreasury(kp, keep) {
  const bal = await balance(kp.publicKey);
  const amount = bal - keep - TRANSFER_FEE_LAMPORTS;
  if (amount < 100_000n) return null; // dust
  return transfer(kp, treasury().publicKey, amount, "sweep to treasury");
}

async function processLaunch(row) {
  const kp = Keypair.fromSecretKey(decrypt(row.creator_secret_enc));

  // A "failed" launch may have actually landed (e.g. confirmation timeout). If the mint exists, fix the status.
  if (row.status !== "launched") {
    const mintInfo = await connection.getAccountInfo(new PublicKey(row.ca));
    if (mintInfo) {
      await db.updateLaunch(row.id, { status: "launched", error: null });
      row.status = "launched";
    }
  }

  if (row.status === "launched") {
    const { gained, sig } = await claimFees(kp);
    if (gained > 0n) await db.recordClaim(row.id, gained, sig); // recorded before forwarding, so a failed forward is retried
    // Fees -> buyback wallet, never the treasury. If any forward fails this throws, and the sweep below
    // does NOT run, so claimed fees can never end up in the treasury. Retried next cycle.
    for (const c of await db.unforwardedClaims(row.id)) {
      await db.markForwarded(c.id, await forwardFees(kp, c.lamports));
    }
    await sweepToTreasury(kp, BigInt(lamports(config.creatorReserveSol))); // leftover launch funding only
  } else {
    // Never launched: return everything to the treasury.
    await sweepToTreasury(kp, 0n);
  }
}

async function tokenBalance(owner, mint) {
  const { value } = await connection.getParsedTokenAccountsByOwner(owner, { mint });
  let amount = 0n;
  let account = null;
  let decimals = 6;
  let programId = null;
  for (const a of value) {
    const info = a.account.data.parsed.info;
    amount += BigInt(info.tokenAmount.amount);
    decimals = info.tokenAmount.decimals;
    account = a.pubkey;
    programId = a.account.owner;
  }
  return { amount, account, decimals, programId };
}

// SOL kept in the buyback wallet for tx fees + the token account rent on the first buy.
const BUYBACK_WALLET_FEE_RESERVE = 5_000_000n; // 0.005 SOL

async function buyback() {
  if (!config.mainTokenCa) return;
  const bb = await buybackWallet(); // spends ONLY from the buyback wallet, never the treasury
  const mint = new PublicKey(config.mainTokenCa);

  let amount = (await balance(bb.publicKey)) - BUYBACK_WALLET_FEE_RESERVE;
  const cap = BigInt(lamports(config.maxBuybackSolPerRun));
  if (amount > cap) amount = cap;
  if (amount < BigInt(lamports(config.minBuybackSol))) return;

  const pre = await tokenBalance(bb.publicKey, mint);
  const tx = await pumpPortalTx({
    publicKey: bb.publicKey.toBase58(),
    action: "buy",
    mint: config.mainTokenCa,
    denominatedInSol: "true",
    amount: sol(amount),
    slippage: 15,
    priorityFee: config.priorityFeeSol,
    pool: "auto",
  });
  tx.sign([bb]);
  const buySig = await sendSigned(tx, "buyback");
  const post = await tokenBalance(bb.publicKey, mint);
  const bought = post.amount - pre.amount;
  console.log(`buyback: ${sol(amount)} SOL -> ${bought} raw tokens (${buySig})`);

  let burnSig = null;
  if (config.burnBuybacks && bought > 0n && post.account) {
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({
      payerKey: bb.publicKey,
      recentBlockhash: blockhash,
      instructions: [createBurnCheckedInstruction(post.account, mint, bb.publicKey, bought, post.decimals, [], post.programId)],
    }).compileToV0Message();
    const burnTx = new VersionedTransaction(msg);
    burnTx.sign([bb]);
    burnSig = await sendSigned(burnTx, "burn buyback");
    console.log(`burned ${bought} raw tokens (${burnSig})`);
  }

  await db.recordBuyback({ lamports: amount, buySig, tokensRaw: bought.toString(), burnSig });
}

export async function runFeeCycle() {
  const rows = await db.sweepableLaunches();
  for (const row of rows) {
    try {
      await processLaunch(row);
    } catch (err) {
      console.error(`fee cycle: ${row.ticker} ${row.ca}:`, err.message);
    }
  }
  try {
    await buyback();
  } catch (err) {
    console.error("buyback:", err.message);
  }
}

export function startFeeLoop() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runFeeCycle();
    } finally {
      running = false;
    }
  };
  setTimeout(tick, 60_000); // first run a minute after boot
  setInterval(tick, config.feeSweepIntervalMin * 60 * 1000);
  buybackWallet().then((bb) =>
    console.log(`fee -> buyback loop every ${config.feeSweepIntervalMin} min (burn=${config.burnBuybacks}); buyback wallet ${bb.publicKey.toBase58()}`),
  );
}
