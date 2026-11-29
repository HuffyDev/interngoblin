import { test, mock } from "node:test";
import assert from "node:assert/strict";
const src = (f) => new URL(`../src/${f}`, import.meta.url).href;

const T = "Treasury1111111111111111111111111111111111";
const BB = { publicKey: { toBase58: () => "BuyBack", toString: () => "BuyBack" }, secretKey: new Uint8Array(64) };
const CREATOR = { publicKey: { toBase58: () => "Creator", toBuffer: () => Buffer.alloc(32) } };
const transfers = [];
let failForward = true;
let wallet = 30_000_000n; // launch leftover + fees
const claims = []; // {id, launch_id, lamports, sweep_sig}
let pendingClaim = 10_000_000n;

mock.module(src("solana.js"), { namedExports: {
  connection: {
    getAccountInfo: async () => ({}),
    getMultipleAccountsInfo: async () => [null, null],
    simulateTransaction: async () => ({ value: { err: null, accounts: [{ lamports: Number(wallet + pendingClaim) }] } }),
  },
  Keypair: { fromSecretKey: (k) => (k === "enc" ? BB : CREATOR), generate: () => BB },
  PublicKey: class { constructor(x) { this.x = x; } static findProgramAddressSync() { return [{ toBuffer: () => Buffer.alloc(32) }]; } toBuffer() { return Buffer.alloc(32); } },
  treasury: () => ({ publicKey: T }),
  balance: async () => wallet,
  transfer: async (from, to, amt, label) => {
    if (label === "fees to buyback wallet" && failForward) throw new Error("rpc down");
    transfers.push({ to: String(to.toBase58?.() ?? to), amt: BigInt(amt), label });
    wallet -= BigInt(amt) + 5000n;
    return "sig-" + transfers.length;
  },
  pumpPortalTx: async () => ({ sign() {} }),
  sendSigned: async () => { wallet += pendingClaim; pendingClaim = 0n; return "claimsig"; },
  lamports: (s) => Math.round(s * 1e9), sol: (l) => Number(l) / 1e9, TRANSFER_FEE_LAMPORTS: 5000n,
}});
mock.module(src("crypto.js"), { namedExports: { encrypt: () => "enc", decrypt: (e) => e } });
mock.module(src("db.js"), { namedExports: {
  sweepableLaunches: async () => [{ id: 1, status: "launched", ca: "Mint", ticker: "T", creator_secret_enc: "x" }],
  updateLaunch: async () => {},
  kvGet: async () => "enc", q: async () => ({ rows: [] }),
  recordClaim: async (launchId, lamports, sig, sweep = null) => { claims.push({ id: claims.length + 1, launch_id: launchId, lamports, sweep_sig: sweep }); return claims.length; },
  unforwardedClaims: async (id) => claims.filter((c) => c.launch_id === id && !c.sweep_sig).map((c) => ({ id: c.id, lamports: c.lamports })),
  markForwarded: async (id, sig) => { claims.find((c) => c.id === id).sweep_sig = sig; },
  recordBuyback: async () => {},
}});

const { runFeeCycle } = await import(src("fees.js"));

test("failed forward: fees are recorded and nothing is swept to the treasury", async () => {
  await runFeeCycle();
  assert.equal(claims.length, 1);
  assert.equal(claims[0].sweep_sig, null);
  assert.equal(transfers.filter((t) => t.to === T).length, 0, "no sweep to treasury");
});

test("next cycle: forwards the owed fees to the buyback wallet first, then sweeps only leftovers", async () => {
  failForward = false;
  await runFeeCycle();
  assert.deepEqual(transfers.map((t) => [t.to, t.label]), [["BuyBack", "fees to buyback wallet"], [T, "sweep to treasury"]]);
  assert.equal(transfers[0].amt, 10_000_000n, "exactly the claimed fees go to buyback");
  assert.ok(transfers[1].amt <= 30_000_000n, `treasury only gets the 0.03 launch leftover, got ${transfers[1].amt}`);
  assert.ok(claims[0].sweep_sig);
});
