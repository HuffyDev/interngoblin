// Recovery tool: lists every creator wallet; with --keys also prints decrypted private keys (base58, Phantom-importable).
//   npm run export-wallets
//   npm run export-wallets -- --keys
import bs58 from "bs58";
import { decrypt } from "../src/crypto.js";
import { q } from "../src/db.js";

const showKeys = process.argv.includes("--keys");
const { rows } = await q("SELECT id,status,ticker,ca,creator_pubkey,creator_secret_enc,fees_claimed_lamports FROM launches ORDER BY id");
for (const r of rows) {
  const line = [r.id, r.status, `$${r.ticker}`, `mint=${r.ca}`, `creator=${r.creator_pubkey}`, `fees=${Number(r.fees_claimed_lamports) / 1e9} SOL`];
  if (showKeys) line.push(`key=${bs58.encode(decrypt(r.creator_secret_enc))}`);
  console.log(line.join("  "));
}
const bbEnc = (await q("SELECT value FROM kv WHERE key='buyback_wallet_enc'")).rows[0]?.value;
if (bbEnc) {
  const { Keypair } = await import("@solana/web3.js");
  const bb = Keypair.fromSecretKey(decrypt(bbEnc));
  console.log(["BUYBACK WALLET", bb.publicKey.toBase58(), ...(showKeys ? [`key=${bs58.encode(bb.secretKey)}`] : [])].join("  "));
}
process.exit(0);
