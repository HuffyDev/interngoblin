// Generates a WALLET_ENCRYPTION_KEY and (optionally) a fresh treasury wallet.
//   npm run gen-keys                  -> encryption key only
//   npm run gen-keys -- --treasury    -> also a new treasury keypair
// Paste the output into Replit Secrets AND store it somewhere safe offline.
import crypto from "node:crypto";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

console.log(`WALLET_ENCRYPTION_KEY=${crypto.randomBytes(32).toString("hex")}`);
if (process.argv.includes("--treasury")) {
  const kp = Keypair.generate();
  console.log(`TREASURY_PRIVATE_KEY=${bs58.encode(kp.secretKey)}`);
  console.log(`# treasury address (send SOL here): ${kp.publicKey.toBase58()}`);
}
