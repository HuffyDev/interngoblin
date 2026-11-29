// Solana helpers: RPC, treasury, signing/sending with simulation-first, and PumpPortal local transactions.
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
  ComputeBudgetProgram,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import bs58 from "bs58";
import { config } from "./config.js";

export const connection = new Connection(config.rpcUrl, "confirmed");
export const sol = (lamports) => Number(lamports) / LAMPORTS_PER_SOL;
export const lamports = (s) => Math.round(s * LAMPORTS_PER_SOL);

let _treasury;
export function treasury() {
  if (!_treasury) {
    if (!config.treasuryPrivateKey) throw new Error("TREASURY_PRIVATE_KEY not set");
    _treasury = Keypair.fromSecretKey(bs58.decode(config.treasuryPrivateKey.trim()));
  }
  return _treasury;
}

// One treasury operation at a time (funding launches vs. buybacks must not race for the same SOL).
let chain = Promise.resolve();
export function withTreasuryLock(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

export async function balance(pubkey) {
  return BigInt(await connection.getBalance(new PublicKey(pubkey), "confirmed"));
}

async function confirm(signature, lastValidBlockHeight) {
  for (;;) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const st = value[0];
    if (st?.err) throw new Error(`tx ${signature} failed: ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return signature;
    const height = await connection.getBlockHeight("confirmed");
    if (height > lastValidBlockHeight) throw new Error(`tx ${signature} expired before confirming`);
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/** Simulate, then send and confirm a signed VersionedTransaction. Simulation failure = nothing is sent. */
export async function sendSigned(tx, label) {
  const sim = await connection.simulateTransaction(tx, { sigVerify: true, commitment: "confirmed" });
  if (sim.value.err) {
    const logs = (sim.value.logs || []).slice(-8).join("\n  ");
    throw new Error(`${label} simulation failed: ${JSON.stringify(sim.value.err)}\n  ${logs}`);
  }
  const { lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
  return confirm(sig, lastValidBlockHeight + 150);
}

/** Plain SOL transfer signed by `from`. */
export async function transfer(from, to, amountLamports, label = "transfer") {
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({
    payerKey: from.publicKey,
    recentBlockhash: blockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1000 }),
      SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: new PublicKey(to), lamports: BigInt(amountLamports) }),
    ],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([from]);
  return sendSigned(tx, label);
}
// Base fee for a 1-signature tx with no priority fee (compute limit set tiny so priority is ~0).
export const TRANSFER_FEE_LAMPORTS = 5000n;

/**
 * PumpPortal local-transaction API: returns an unsigned VersionedTransaction for `body`
 * (create / buy / sell / collectCreatorFee). We sign it ourselves, keys never leave this server.
 */
export async function pumpPortalTx(body) {
  const res = await fetch("https://pumpportal.fun/api/trade-local", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status !== 200) throw new Error(`PumpPortal ${body.action} ${res.status}: ${await res.text()}`);
  return VersionedTransaction.deserialize(new Uint8Array(await res.arrayBuffer()));
}

export { Keypair, PublicKey, bs58 };
