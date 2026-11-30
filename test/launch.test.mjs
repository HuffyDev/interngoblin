import { test, mock } from "node:test";
import assert from "node:assert/strict";

process.env.DRY_RUN = "false";
delete process.env.PINATA_JWT;
delete process.env.SITE_URL;

const CA = "Mint111111111111111111111111111111111111111";
let n = 0;
const kp = (addr) => ({ publicKey: { toBase58: () => addr }, secretKey: new Uint8Array(64) });
const calls = { saved: null, updates: [], portal: null };

mock.module("../src/image.js", { namedExports: { tokenImage: async () => ({ image: Buffer.from("png"), source: "ai" }) } });
mock.module("../src/crypto.js", { namedExports: { encrypt: () => "enc" } });
mock.module("../src/solana.js", {
  namedExports: {
    Keypair: { generate: () => (n++ === 0 ? kp(CA) : kp("Creator11111111111111111111111111111111111")) },
    treasury: () => kp("Treasury1111111111111111111111111111111111"),
    withTreasuryLock: (fn) => fn(),
    balance: async () => 10_000_000_000n,
    transfer: async () => "fundsig",
    lamports: (s) => Math.round(s * 1e9),
    sol: (l) => Number(l) / 1e9,
    pumpPortalTx: async (body) => ((calls.portal = body), { sign() {} }),
    sendSigned: async () => "createsig",
  },
});
mock.module("../src/db.js", {
  namedExports: {
    insertLaunch: async () => 1,
    updateLaunch: async (_id, f) => calls.updates.push(f),
    saveAsset: async (ca, image, meta) => (calls.saved = { ca, image, meta }),
  },
});

const { launchToken } = await import("../src/launch.js");

test("without Pinata, image + metadata are self-hosted and the create tx points at them", async () => {
  const r = await launchToken({
    name: "Sad Elephant", ticker: "SADPHANT", description: "very sad", imagePrompt: "x",
    tweetId: "1", tweetUrl: "https://x.com/a/status/1", requester: { id: "9", username: "a" },
  });
  assert.equal(r.ca, CA);
  assert.equal(calls.saved.ca, CA);
  assert.equal(calls.saved.meta.image, `https://interngoblin.replit.app/img/${CA}.png`);
  assert.equal(calls.saved.meta.symbol, "SADPHANT");
  assert.equal(calls.portal.tokenMetadata.uri, `https://interngoblin.replit.app/meta/${CA}.json`);
  assert.equal(calls.portal.amount, 0); // never a dev buy
  assert.ok(calls.updates.some((u) => u.status === "launched"));
});
